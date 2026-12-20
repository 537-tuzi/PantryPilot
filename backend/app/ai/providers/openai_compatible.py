"""OpenAI 兼容 Chat Completions 适配器（C 组）。

只实现“模型调用 + 结构化输出解析”，遵守：
- 不接触数据库、不写库存、不扣减（铁律：AI 只给建议）；
- 厂商错误码统一映射到本仓 AppError 子类；
- 输出不符合契约时抛 AIOutputInvalidError，由服务层转成 422。
"""

from __future__ import annotations

import logging
from decimal import Decimal
from typing import Any

import httpx
from pydantic import ValidationError

from app.ai.contracts import IngredientDraft, MealPlan
from app.ai.errors_map import from_http_status, vendor_error_type
from app.ai.parser import parse_json
from app.ai.prompts import (
    INGREDIENT_DRAFT_VERSION,
    ingredient_draft_messages,
    meal_plan_messages,
)
from app.ai.provider import AIProvider, MealPlanContext
from app.core.errors import AIOutputInvalidError, AIProviderError, AITimeoutError

# 厂商错误体的**结构化**类型字段里的关键词（不是自由文本 message，
# 因此不违反「不按 message 文本分支」的规范）。
_QUOTA_ERROR_TYPES = (
    "insufficient_balance",
    "insufficient_quota",
    "billing_hard_limit",
    "payment_required",
    "quota_exceeded",
)
_AUTH_ERROR_TYPES = (
    "authentication",
    "invalid_api_key",
    "invalid_authentication",
    "permission_denied",
    "unauthorized",
    "account_deactivated",
)


logger = logging.getLogger(__name__)


def _normalize_quantities(raw: Any) -> tuple[Any, list[str]]:
    """把「数量写成了非数字」的字段归一为空，并记下被归一的项。

    为什么：契约自己写着「**字段不确定时必须留空或写入 uncertainties，不得猜测**」。
    而模型给「需要采购的食材」写数量时经常写成「适量」「2-3 个」这类 —— Decimal 解析不了，
    于是**整份计划**被判不合规（422）被丢掉，用户只能重试（实测约 1/10 概率）。

    数量本来就是**可空**字段，留空后前端会显示「适量（未定量）」让用户自己填 ——
    这正是契约想要的行为；而「数量未知」这件事本身要**告诉用户**，所以记进 warnings。
    """
    notes: list[str] = []

    def walk(node: Any, path: str) -> None:
        if isinstance(node, dict):
            for key, value in list(node.items()):
                if key == "quantity" and value is not None and not isinstance(value, bool):
                    if not _is_decimal_like(value):
                        node[key] = None
                        label = path or "quantity"
                        notes.append(f"{label} 的数量无法解析（{value}），已留空待填")
                else:
                    walk(value, f"{path}.{key}" if path else key)
        elif isinstance(node, list):
            for index, value in enumerate(node):
                walk(value, f"{path}[{index}]")

    walk(raw, "")
    return raw, notes


def _is_decimal_like(value: Any) -> bool:
    """判断这个值能不能解析成一个有限的小数（NaN / Infinity 不算）。"""
    try:
        parsed = Decimal(str(value))
    except Exception:
        return False
    return parsed.is_finite()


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
        max_completion_tokens: int = 16384,
        thinking_type: str = "",
        reasoning_effort: str = "",
        client: httpx.Client | None = None,
    ) -> None:
        if not base_url or not model:
            raise AIProviderError("AI provider requires LLM_BASE_URL and LLM_MODEL")
        self._model = model
        # 显式下发 token 上限：厂商默认值偏小时，「思考 + JSON」会被截断
        # （finish_reason=length → JSON 不完整 → AIOutputInvalidError）。
        self._max_completion_tokens = max_completion_tokens
        # 思考控制：默认**不发**（各厂商默认行为不同，乱发会被拒）。
        # 显式配置后才带 thinking 参数，且不支持时自动降级去掉。
        self._thinking_type = thinking_type.strip()
        # 思考强度（reasoning_effort）。实测 MiniMax 的 M3.1-Flash：
        # 默认（自适应）单次要 46.4 秒、思考 19256 字；`low` 只要 **5.2 秒**、思考 890 字，
        # 而模型还是同一个。厂商不接受该参数时会自动降级去掉。
        self._reasoning_effort = reasoning_effort.strip()
        # 最近一次调用的结构化输出档位与尝试次数，供审计表记录（不参与业务判断）
        self._structured_mode = "json_object"
        self._attempts = 0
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

    @property
    def model(self) -> str:
        """当前端点使用的模型名（审计表用，不含任何密钥）。"""
        return self._model

    @property
    def structured_mode(self) -> str:
        """最近一次调用的结构化输出档位：json_object / prompt_embedded。"""
        return self._structured_mode

    @property
    def attempts(self) -> int:
        """最近一次调用实际发出的请求次数（含降档重试）。"""
        return max(self._attempts, 1)

    def parse_ingredient_drafts(self, text: str) -> list[IngredientDraft]:
        """把自然语言解析为待确认的录入草稿，不写数据库。"""
        system, user = ingredient_draft_messages(text)
        raw = self._chat_json(system, user)
        raw, notes = _normalize_quantities(raw)
        if notes:
            # 录入路径没有 warnings 通道，先记日志（数量留空时用户会看到空值，自己补）
            logger.warning("AI ingredient output had non-numeric quantities: %s", notes)
        drafts = raw.get("drafts") if isinstance(raw, dict) else None
        if not isinstance(drafts, list):
            raise AIOutputInvalidError("AI ingredient output missing 'drafts' list")
        try:
            return [IngredientDraft.model_validate(item) for item in drafts]
        except ValidationError as exc:
            fields = sorted({".".join(str(part) for part in err["loc"]) for err in exc.errors()})
            logger.warning("AI ingredient output did not match the schema: fields=%s", fields)
            raise AIOutputInvalidError(
                "AI ingredient output did not match the schema",
                details={"fields": fields},
            ) from exc

    def generate_meal_plan(self, context: MealPlanContext) -> MealPlan:
        """生成候选膳食计划，不写数据库、不扣库存。"""
        system, user = meal_plan_messages(context)
        raw = self._chat_json(system, user)
        raw, notes = _normalize_quantities(raw)
        if not isinstance(raw, dict):
            raise AIOutputInvalidError("AI meal plan output must be a JSON object")
        try:
            plan = MealPlan.model_validate(raw)
        except ValidationError as exc:
            # 记下**失败的字段路径**（不含模型输出的具体值）——
            # 否则线上只看到一句「did not match the schema」，无从判断是
            # 份数越界、分钟数为 0，还是数量写成了「适量」。
            fields = sorted({".".join(str(part) for part in err["loc"]) for err in exc.errors()})
            logger.warning("AI meal plan output did not match the schema: fields=%s", fields)
            raise AIOutputInvalidError(
                "AI meal plan output did not match the schema",
                details={"fields": fields},
            ) from exc
        if notes:
            # 被归一的项要让用户知道（数量留空需要人来填）
            plan.warnings = [*plan.warnings, *notes]
        return plan

    def close(self) -> None:
        """关闭自己创建的 HTTP 客户端；外部注入的客户端由调用方管理。"""
        if self._owns_client:
            self._client.close()

    def _chat_json(self, system: str, user: str) -> Any:
        """调用 chat completions 并解析出 JSON 对象。

        **降级阶梯**：厂商不支持某个可选参数时会直接 400（错误体里点名那个参数）。
        这时**逐个去掉再试**，而不是一次失败就整个放弃：

        1. `thinking` —— 只有显式配置了 `thinking_type` 才会带（各厂商默认行为不同，
           乱发会被拒）；不支持就去掉。
        2. `max_completion_tokens` —— 老厂商只认 `max_tokens`，或根本不认识这个参数。
        3. `response_format` —— prompt 已要求「只输出 JSON」，弱约束下仍可工作
           （设计文档 §3.9 三档降级的第一档）。
        """
        payload: dict[str, Any] = {
            "model": self._model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "response_format": {"type": "json_object"},
            "max_completion_tokens": self._max_completion_tokens,
        }
        if self._thinking_type:
            payload["thinking"] = {"type": self._thinking_type}
        if self._reasoning_effort:
            payload["reasoning_effort"] = self._reasoning_effort
        response = self._post(payload)
        self._attempts = 1
        self._structured_mode = "json_object"

        for _ in range(len(_REJECTABLE_PARAMS)):
            if response.status_code != 400:
                break
            rejected = _rejected_parameter(response)
            if rejected is None:
                break
            payload.pop(rejected, None)
            response = self._post(payload)
            self._attempts += 1
            if rejected == "response_format":
                self._structured_mode = "prompt_embedded"

        self._raise_for_status(response)
        try:
            body = response.json()
        except ValueError as exc:
            raise AIOutputInvalidError("AI provider returned non-JSON body") from exc
        try:
            content = body["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise AIOutputInvalidError("AI provider response missing message content") from exc
        if not isinstance(content, str):
            raise AIOutputInvalidError("AI provider message content is not text")
        return parse_json(content)

    def _post(self, payload: dict[str, Any]) -> httpx.Response:
        """发一次 chat completions 请求，网络异常转本仓错误。"""
        try:
            return self._client.post("/chat/completions", json=payload)
        except httpx.TimeoutException as exc:
            raise AITimeoutError("AI provider timed out") from exc
        except httpx.RequestError as exc:
            raise AIProviderError("AI provider request failed") from exc

    @staticmethod
    def _raise_for_status(response: httpx.Response) -> None:
        """把厂商错误映射到本仓错误类。

        映射**只在 `app/ai/errors_map.py` 一处做**（该模块的定位就是
        「厂商错误 → 本仓错误的唯一映射点」），这里只负责把厂商响应喂给它。
        """
        if response.status_code < 400:
            return
        try:
            body = response.text
        except Exception:
            body = ""
        plan = from_http_status(
            response.status_code,
            code=vendor_error_type(body),
            body=body,
        )
        raise plan.error


def _vendor_error_type(response: httpx.Response) -> str:
    """提取厂商错误体里的**结构化**类型标识（error.type / error.code），取小写。

    解析不出来就返回空串 —— 调用方据此退回「只看 HTTP 状态码」的旧逻辑。
    """
    try:
        body = response.json()
    except Exception:
        return ""
    if not isinstance(body, dict):
        return ""
    error = body.get("error")
    if isinstance(error, dict):
        parts = [str(error.get(key, "")) for key in ("type", "code")]
        return " ".join(parts).lower()
    return str(body.get("code", "")).lower()


# 可以被厂商拒绝、因而去掉后重试的可选参数（顺序即降级优先级）。
_REJECTABLE_PARAMS = (
    "thinking",
    "reasoning_effort",
    "max_completion_tokens",
    "response_format",
)


def _rejected_parameter(response: httpx.Response) -> str | None:
    """从 400 的错误体里判断是**哪个**可选参数被拒了。

    这里读的是**厂商的报错文本**（不是用户数据），与既有的 `_format_unsupported` 同一套路。
    认不出来就返回 None —— 调用方据此走「按 HTTP 状态码」的旧逻辑。
    """
    try:
        body = response.text.lower()
    except Exception:
        return None
    for name in _REJECTABLE_PARAMS:
        if name in body:
            return name
    # 老口径：厂商只说「不支持」没点名参数（部分国产端点对 response_format 就是这样）
    if any(marker in body for marker in ("not supported", "unsupported")):
        return "response_format"
    return None


def _format_unsupported(response: httpx.Response) -> bool:
    """判断 400 是否因为端点不支持 response_format（据此降档重试）。"""
    try:
        body = response.text.lower()
    except Exception:
        return True
    return any(
        marker in body
        for marker in ("response_format", "json_object", "not supported", "unsupported")
    )
