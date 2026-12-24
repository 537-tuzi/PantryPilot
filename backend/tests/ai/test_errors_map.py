"""错误映射与输出解析测试（C 组，S2-1/S2-4）。"""

from __future__ import annotations

import pytest
from pydantic import BaseModel, Field, ValidationError

from app.ai.errors_map import (
    UpstreamError,
    from_http_status,
    looks_like_format_unsupported,
    plan_upstream_error,
    vendor_error_type,
)
from app.ai.parser import extract_json_payload, parse_json, parse_typed, validation_feedback
from app.core.errors import (
    AIAuthError,
    AIOutputInvalidError,
    AIProviderError,
    AIQuotaExceededError,
    AITimeoutError,
    RateLimitedError,
)


def test_status_429_is_rate_limited() -> None:
    plan = from_http_status(429)
    assert isinstance(plan.error, RateLimitedError)
    assert plan.retryable
    assert not plan.counts_toward_breaker


def test_quota_exhausted_is_not_retryable() -> None:
    # 额度耗尽现在有**专属错误码**（BUG-013）：前端据此提示「充值 / 换服务商」，
    # 而不是笼统的「请求过于频繁，请稍后再试」—— 余额问题重试没有用。
    plan = from_http_status(429, code="insufficient_quota", body="billing exhausted")
    assert isinstance(plan.error, AIQuotaExceededError)
    assert not plan.retryable


def test_balance_exhausted_maps_to_quota_error() -> None:
    """厂商回 402 + insufficient_balance（实测 MiniMax）→ 额度不足，不是「服务不可用」。"""
    plan = from_http_status(
        402,
        code="insufficient_balance_error",
        body="insufficient balance (1008)",
    )
    assert isinstance(plan.error, AIQuotaExceededError)
    assert not plan.retryable


def test_invalid_api_key_maps_to_auth_error() -> None:
    """key 失效 → 专属错误码；**不能是 401**（那会让前端跳登录页）。"""
    plan = from_http_status(401, code="invalid_api_key")
    assert isinstance(plan.error, AIAuthError)
    assert plan.error.status_code == 502
    assert not plan.retryable


def test_vendor_error_type_reads_structured_field() -> None:
    body = '{"type":"error","error":{"type":"insufficient_balance_error","message":"x"}}'
    assert vendor_error_type(body) == "insufficient_balance_error"
    assert vendor_error_type("not json") == ""
    assert vendor_error_type('{"error":{"code":"invalid_api_key"}}') == "invalid_api_key"


def test_timeout_mapping() -> None:
    for status in (408, 504):
        plan = from_http_status(status)
        assert isinstance(plan.error, AITimeoutError)
        assert plan.retryable


def test_server_error_mapping() -> None:
    plan = from_http_status(500)
    assert isinstance(plan.error, AIProviderError)
    assert plan.retryable
    assert plan.counts_toward_breaker


def test_format_unsupported_triggers_downgrade() -> None:
    plan = from_http_status(400, body="Unknown parameter: response_format")
    assert plan.downgrade
    assert not plan.retryable


def test_looks_like_format_unsupported_only_on_client_errors() -> None:
    err = UpstreamError(upstream_status=500, body="response_format not supported")
    assert not looks_like_format_unsupported(err)


def test_plan_upstream_error_never_leaks_status() -> None:
    err = UpstreamError(upstream_status=503)
    plan = plan_upstream_error(err)
    assert str(503) not in plan.error.message


def test_extract_json_from_fence_and_prose() -> None:
    assert extract_json_payload('```json\n{"a":1}\n```') == '{"a":1}'
    assert extract_json_payload('这里是 {"a":1} 结果') == '{"a":1}'


def test_parse_json_rejects_nan() -> None:
    with pytest.raises(AIOutputInvalidError):
        parse_json('{"a": NaN}')


def test_parse_typed_validates_contract() -> None:
    class Item(BaseModel):
        count: int = Field(ge=1, le=12)

    assert parse_typed('{"count": 3}', Item).count == 3
    with pytest.raises(AIOutputInvalidError) as exc:
        parse_typed('{"count": 99}', Item)
    assert "count" in str(exc.value)


def test_validation_feedback_is_concise() -> None:
    class Item(BaseModel):
        count: int = Field(ge=1)

    try:
        Item.model_validate({"count": 0})
    except ValidationError as exc:
        assert "count" in validation_feedback(exc)
