"""厂商错误 → 本仓错误的唯一映射点（C 组，S2-1）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §3.11。
厂商状态码不透传给用户；错误只在这里映射一次。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal
from typing import Any

from app.core.errors import (
    AIAuthError,
    AIProviderError,
    AIQuotaExceededError,
    AITimeoutError,
    AppError,
    RateLimitedError,
)

# 厂商错误体里表示「额度/余额不足」的结构化类型关键词。
# 命中这些要单独成一个错误码：余额不足时「稍后重试」**没有用**（要充值或换服务商）。
_QUOTA_MARKERS = (
    "insufficient_balance",
    "insufficient_quota",
    "credit_balance_exhausted",
    "billing_hard_limit",
    "billing",
    "payment_required",
    "quota_exceeded",
)
# 表示「模型服务商的 key 无效 / 无权限」的结构化类型关键词。
_AUTH_MARKERS = (
    "authentication",
    "invalid_api_key",
    "invalid_authentication",
    "unauthorized",
    "permission_denied",
    "account_deactivated",
)

# 厂商在「不支持该参数」时常用的错误措辞，用于能力降档判断。
_FORMAT_UNSUPPORTED_MARKERS = (
    "response_format",
    "json_schema",
    "not supported",
    "unsupported",
    "unknown parameter",
)


class UpstreamError(AppError):
    """厂商调用失败。

    自身状态码固定 502，真实状态码放在 upstream_status，由 plan_upstream_error
    重新映射成 429 / 504 / 502。即使有人绕过 client 直接调用 Provider，
    也不会把厂商状态码泄给用户。
    """

    status_code = 502
    code = "AI_PROVIDER_ERROR"

    def __init__(
        self,
        *,
        upstream_status: int,
        upstream_code: str = "",
        message: str = "",
        retry_after: Decimal | None = None,
        body: str = "",
    ) -> None:
        super().__init__(message or "模型服务调用失败")
        self.upstream_status = upstream_status
        self.upstream_code = upstream_code
        self.retry_after = retry_after
        self.body = body


@dataclass(frozen=True, slots=True)
class ErrorPlan:
    """一个厂商错误的处置方案。"""

    error: AppError
    retryable: bool
    counts_toward_breaker: bool
    delay: timedelta | None = None
    downgrade: bool = False
    """是否应降低结构化输出档位（厂商明确说不支持该参数）。"""


def vendor_error_type(body: str) -> str:
    """从厂商错误体里提取**结构化**的类型标识（error.type / error.code），取小写。

    形如（MiniMax / OpenAI 兼容）：
      {"type":"error","error":{"type":"insufficient_balance_error","message":"..."}}
      {"error":{"code":"invalid_api_key","type":"invalid_api_key","message":"..."}}

    用的是**结构化字段**，不是自由文本 message —— 规范要求「按 code/status 分支，
    不按 message 文本分支」。解析不出来就返回空串。
    """
    try:
        parsed = json.loads(body)
    except Exception:
        return ""
    if not isinstance(parsed, dict):
        return ""
    error = parsed.get("error")
    if isinstance(error, dict):
        parts = [str(error.get(key, "")).strip() for key in ("type", "code")]
        return " ".join(part for part in parts if part).lower()
    return str(parsed.get("code", "")).strip().lower()


def looks_like_format_unsupported(error: UpstreamError) -> bool:
    """判断错误是否意味着「该厂商不支持这个结构化输出参数」。"""
    if error.upstream_status not in {400, 404, 422}:
        return False
    haystack = f"{error.upstream_code} {error.body} {error.message}".lower()
    return any(marker in haystack for marker in _FORMAT_UNSUPPORTED_MARKERS)


def from_http_status(
    status: int,
    *,
    code: str = "",
    body: str = "",
    retry_after: Decimal | None = None,
) -> ErrorPlan:
    """从 HTTP 状态码构造错误方案（Provider 层的统一入口）。

    注意：insufficient_quota（配额耗尽）虽是 429 但**不可重试**——
    按状态码区分不了，必须看错误码。这正是"错误映射要看错误体"的实例。
    """
    upstream = UpstreamError(
        upstream_status=status,
        upstream_code=code,
        retry_after=retry_after,
        body=body,
    )
    lowered = f"{code} {body}".lower()
    # 额度/余额不足与鉴权失败要**单独**成错误码（BUG-013）：
    # 它们都不是「稍后重试」能解决的 —— 前端按 code 分支给出可执行提示。
    if status == 402 or any(marker in lowered for marker in _QUOTA_MARKERS):
        return ErrorPlan(
            error=AIQuotaExceededError(
                "模型服务额度或余额不足",
                details={"provider_code": code},
            ),
            retryable=False,
            counts_toward_breaker=False,
        )
    if status == 401 or any(marker in lowered for marker in _AUTH_MARKERS):
        # ⚠️ 刻意不是 401 状态码：那会让前端的全局 401 处理器跳登录页，
        # 而「模型服务商的 key 失效」与用户登录状态无关。
        return ErrorPlan(
            error=AIAuthError("模型服务鉴权失败", details={"provider_code": code}),
            retryable=False,
            counts_toward_breaker=False,
        )
    if status == 429:
        details: dict[str, Any] = {"provider_code": code}
        if retry_after is not None:
            details["retry_after_seconds"] = str(retry_after)
        delay = (
            timedelta(seconds=float(retry_after))
            if retry_after is not None and retry_after > 0
            else None
        )
        return ErrorPlan(
            error=RateLimitedError("模型服务限流，请稍后重试", details=details),
            retryable=True,
            counts_toward_breaker=False,
            delay=delay,
        )
    if status in {408, 504}:
        return ErrorPlan(
            error=AITimeoutError("模型服务响应超时"),
            retryable=True,
            counts_toward_breaker=True,
        )
    plan = plan_upstream_error(upstream)
    if looks_like_format_unsupported(upstream):
        return ErrorPlan(
            error=plan.error,
            retryable=plan.retryable,
            counts_toward_breaker=plan.counts_toward_breaker,
            delay=plan.delay,
            downgrade=True,
        )
    return plan


def plan_upstream_error(error: UpstreamError) -> ErrorPlan:
    """把厂商错误映射为本仓的 AI 错误类，并给出处置方式。"""
    status = error.upstream_status
    if status == 429:
        return ErrorPlan(
            error=RateLimitedError("模型服务限流，请稍后重试"),
            retryable=True,
            counts_toward_breaker=False,
        )
    if status in {408, 504}:
        return ErrorPlan(
            error=AITimeoutError("模型服务响应超时"),
            retryable=True,
            counts_toward_breaker=True,
        )
    if status in {400, 401, 402, 403, 404, 422}:
        return ErrorPlan(
            error=AIProviderError("模型服务拒绝了本次请求"),
            retryable=False,
            counts_toward_breaker=False,
        )
    return ErrorPlan(
        error=AIProviderError("模型服务不可用"),
        retryable=True,
        counts_toward_breaker=True,
    )
