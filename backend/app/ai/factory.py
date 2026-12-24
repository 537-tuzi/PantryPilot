"""Provider 工厂（C 组）。

依据 docs/research/2026-11-21-AI层落地设计调研.md §3.12 的裁决：
LLM_API_KEY / LLM_MODEL 缺失时**不拒绝启动**，而是返回 None，让 AI 端点降级为
AIProviderError(502)，其余（库存/临期）功能照常工作。
"""

from __future__ import annotations

from app.ai.provider import AIProvider
from app.ai.resilience import CircuitBreaker
from app.core.config import settings

# 熔断器按 (端点, 模型) 维度跨请求共享：连续上游故障在进程内累计
_BREAKERS: dict[str, CircuitBreaker] = {}


def _breaker_for(base_url: str, model: str) -> CircuitBreaker:
    """取（或建）指定端点+模型的共享熔断器。"""
    return _BREAKERS.setdefault(f"{base_url}|{model}", CircuitBreaker())


def build_provider() -> AIProvider | None:
    """按配置构造模型 Provider；未配置完整时返回 None（软校验）。

    只有 base_url / api_key / model 三项都非空时才尝试接入，避免用占位配置
    产生无意义的真实请求。
    """
    if not (settings.llm_base_url and settings.llm_api_key and settings.llm_model):
        return None

    from app.ai.providers import OpenAICompatibleProvider

    return OpenAICompatibleProvider(
        base_url=settings.llm_base_url,
        api_key=settings.llm_api_key,
        model=settings.llm_model,
        timeout_seconds=settings.llm_timeout_seconds,
        max_completion_tokens=settings.llm_max_completion_tokens,
        thinking_type=settings.llm_thinking_type,
        reasoning_effort=settings.llm_reasoning_effort,
        breaker=_breaker_for(settings.llm_base_url, settings.llm_model),
    )
