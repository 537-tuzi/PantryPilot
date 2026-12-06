"""脚本化假 Provider（C 组，S2-7 L2 层）。

关键点：通过 httpx.MockTransport 驱动**真实的** OpenAICompatibleProvider，
测的是完整管线（JSON 解析 → Schema 校验 → 错误映射），而不是空壳假对象。

脚本用尽后重复最后一步，从而可测「重试到上限仍失败」的路径。
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass

import httpx

from app.ai.providers import OpenAICompatibleProvider
from app.core.errors import AIProviderError, AITimeoutError, RateLimitedError


@dataclass(frozen=True, slots=True)
class RawReply:
    """脚本步骤：返回一段原始文本（可能不是合法 JSON）。"""

    text: str


@dataclass(frozen=True, slots=True)
class Failure:
    """脚本步骤：以 HTTP 状态码失败。"""

    status: int


ProviderStep = RawReply | Failure


class ScriptedProvider:
    """按脚本顺序返回响应的 Provider，包装真实适配器。"""

    def __init__(self, script: Sequence[ProviderStep]) -> None:
        if not script:
            raise ValueError("script 不能为空")
        self._script = list(script)
        self.calls = 0

    def build(self) -> OpenAICompatibleProvider:
        """构造一个注入了 MockTransport 的真实 Provider。"""
        provider = self

        def handler(request: httpx.Request) -> httpx.Response:
            index = min(provider.calls, len(provider._script) - 1)
            step = provider._script[index]
            provider.calls += 1
            if isinstance(step, Failure):
                return httpx.Response(step.status, json={"error": "mock failure"})
            body = {"choices": [{"message": {"content": step.text}}]}
            return httpx.Response(200, json=body)

        client = httpx.Client(
            transport=httpx.MockTransport(handler),
            base_url="https://mock.local/v1",
            headers={"Authorization": "Bearer test"},
        )
        return OpenAICompatibleProvider(
            base_url="https://mock.local/v1",
            api_key="test",
            model="mock-model",
            client=client,
        )

    @classmethod
    def from_json(cls, steps: list[dict[str, object]]) -> ScriptedProvider:
        """从 case JSON 的 provider_script 构造。"""
        parsed: list[ProviderStep] = []
        for step in steps:
            if step.get("kind") == "reply":
                parsed.append(RawReply(text=str(step.get("text", ""))))
            elif step.get("kind") == "failure":
                parsed.append(Failure(status=int(step.get("status", 500))))
        if not parsed:
            raise ValueError("case 的 provider_script 无有效步骤")
        return cls(parsed)


def error_code_of(exc: Exception) -> str:
    """把本仓异常映射到评测集使用的错误码字符串。"""
    if isinstance(exc, RateLimitedError):
        return "RATE_LIMITED"
    if isinstance(exc, AITimeoutError):
        return "AI_TIMEOUT"
    if isinstance(exc, AIProviderError):
        return "AI_PROVIDER_ERROR"
    if exc.__class__.__name__ == "AIOutputInvalidError":
        return "AI_OUTPUT_INVALID"
    return "UNEXPECTED"


def reply_json(obj: object) -> str:
    """把对象序列化为模型回复文本。"""
    return json.dumps(obj, ensure_ascii=False)
