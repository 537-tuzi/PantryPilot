"""OpenAI 兼容 Chat Completions 适配器（C 组）。

只实现“模型调用 + 结构化输出解析”，遵守：
- 不接触数据库、不写库存、不扣减（铁律：AI 只给建议）；
- 厂商错误码统一映射到本仓 AppError 子类；
- 输出不符合契约时抛 AIOutputInvalidError，由服务层转成 422。
"""

from __future__ import annotations

import json
import re
from typing import Any

import httpx
from pydantic import ValidationError

from app.ai.contracts import IngredientDraft, MealPlan
from app.ai.prompts import (
    INGREDIENT_DRAFT_VERSION,
    ingredient_draft_messages,
    meal_plan_messages,
)
from app.ai.provider import AIProvider, MealPlanContext
from app.core.errors import AIOutputInvalidError, AIProviderError, AITimeoutError, RateLimitedError

_FENCE_RE = re.compile(r"^\s*```(?:json)?\s*(.*?)\s*```\s*$", re.DOTALL)


class OpenAICompatibleProvider(AIProvider):
    """对接任意 OpenAI 兼容的 /chat/completions 端点。"""

    name = "openai-compatible"

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        timeout_seconds: float = 20.0,
        client: httpx.Client | None = None,
    ) -> None:
        if not base_url or not model:
            raise AIProviderError("AI provider requires LLM_BASE_URL and LLM_MODEL")
        self._model = model
        self._owns_client = client is None
        self._client = client or httpx.Client(
            base_url=base_url.rstrip("/"),
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=httpx.Timeout(timeout_seconds),
        )

    @property
    def prompt_version(self) -> str:
        """当前端点使用的 prompt 版本（两种能力共用时以录入版本标识）。"""
        return INGREDIENT_DRAFT_VERSION

    def parse_ingredient_drafts(self, text: str) -> list[IngredientDraft]:
        """把自然语言解析为待确认的录入草稿，不写数据库。"""
        system, user = ingredient_draft_messages(text)
        raw = self._chat_json(system, user)
        drafts = raw.get("drafts") if isinstance(raw, dict) else None
        if not isinstance(drafts, list):
            raise AIOutputInvalidError("AI ingredient output missing 'drafts' list")
        try:
            return [IngredientDraft.model_validate(item) for item in drafts]
        except ValidationError as exc:
            raise AIOutputInvalidError("AI ingredient output did not match the schema") from exc

    def generate_meal_plan(self, context: MealPlanContext) -> MealPlan:
        """生成候选膳食计划，不写数据库、不扣库存。"""
        system, user = meal_plan_messages(context)
        raw = self._chat_json(system, user)
        if not isinstance(raw, dict):
            raise AIOutputInvalidError("AI meal plan output must be a JSON object")
        try:
            return MealPlan.model_validate(raw)
        except ValidationError as exc:
            raise AIOutputInvalidError("AI meal plan output did not match the schema") from exc

    def close(self) -> None:
        """关闭自己创建的 HTTP 客户端；外部注入的客户端由调用方管理。"""
        if self._owns_client:
            self._client.close()

    def _chat_json(self, system: str, user: str) -> Any:
        """调用 chat completions 并解析出 JSON 对象。"""
        try:
            response = self._client.post(
                "/chat/completions",
                json={
                    "model": self._model,
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                    "response_format": {"type": "json_object"},
                },
            )
        except httpx.TimeoutException as exc:
            raise AITimeoutError("AI provider timed out") from exc
        except httpx.RequestError as exc:
            raise AIProviderError("AI provider request failed") from exc

        self._raise_for_status(response)
        try:
            payload = response.json()
        except ValueError as exc:
            raise AIOutputInvalidError("AI provider returned non-JSON body") from exc
        try:
            content = payload["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise AIOutputInvalidError("AI provider response missing message content") from exc
        if not isinstance(content, str):
            raise AIOutputInvalidError("AI provider message content is not text")
        return _extract_json(content)

    @staticmethod
    def _raise_for_status(response: httpx.Response) -> None:
        """把厂商状态码映射到本仓错误类；原始状态码不透传给用户。"""
        code = response.status_code
        if code < 400:
            return
        if code == 429:
            raise RateLimitedError("AI provider rate limit reached")
        if code in (408, 504):
            raise AITimeoutError("AI provider timed out")
        raise AIProviderError(f"AI provider returned HTTP {code}")


def _extract_json(content: str) -> Any:
    """从模型文本中解析 JSON，兼容可选的 Markdown 代码围栏。"""
    fenced = _FENCE_RE.match(content)
    candidate = fenced.group(1) if fenced else content
    try:
        return json.loads(candidate)
    except json.JSONDecodeError as exc:
        raise AIOutputInvalidError("AI provider output is not valid JSON") from exc
