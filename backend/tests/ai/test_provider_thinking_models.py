"""Provider 对**思考型模型**的支持与厂商错误码区分（台账 BUG-019 / BUG-013）。

背景（2026-12-19 真实 MiniMax 订阅 Key 实测）：

- `MiniMax-M3.1-Flash` 是**强制思考**的模型（`thinking.type=disabled` 与
  `reasoning_effort=none` 都被上游 400 拒绝：``requires adaptive thinking``），
  单次实测 **13.7~76.7 秒**；
- `MiniMax-M2.7-highspeed` **不思考**（3.8 秒），但它把思考文本**内联进 content**
  （形如 ``<think>…</think>{JSON}``）—— 不剥离就一定解析失败；
- 厂商默认值偏小时，「思考 + JSON」会被截断（`finish_reason=length`）→ JSON 不完整；
- 上游的「余额不足(402)」/「key 失效(401)」若一律落成笼统的 502，
  前端只能提示「稍后重试」—— 而这两种情况**重试没有用**。

所以本文件覆盖四件事：
1. 显式下发 `max_completion_tokens`，避免输出被截断；
2. 剥离内联的 ``<think>…</think>``；
3. 厂商 402/401 映射成**可区分**的错误码；
4. 不支持的参数按阶梯降级重试。
"""

from __future__ import annotations

import json

import httpx
import pytest

from app.ai.providers.openai_compatible import OpenAICompatibleProvider
from app.core.errors import AIAuthError, AIProviderError, AIQuotaExceededError


def _provider(handler: object, **kwargs: object) -> OpenAICompatibleProvider:
    client = httpx.Client(
        transport=httpx.MockTransport(handler),  # type: ignore[arg-type]
        base_url="https://mock.local/v1",
        headers={"Authorization": "Bearer test"},
    )
    return OpenAICompatibleProvider(
        base_url="https://mock.local/v1",
        api_key="test",
        model="mock-model",
        client=client,
        **kwargs,  # type: ignore[arg-type]
    )


def _drafts_response(content: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})


# ── 1. token 上限显式下发 ────────────────────────────────────────────────


def test_sends_max_completion_tokens_so_output_is_not_truncated() -> None:
    """厂商默认值偏小时「思考 + JSON」会被截断 → 必须显式下发上限。"""
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return _drafts_response('{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}')

    _provider(handler).parse_ingredient_drafts("买了两个鸡蛋")
    assert calls[0]["max_completion_tokens"] == 16384


def test_max_completion_tokens_is_configurable() -> None:
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return _drafts_response('{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}')

    _provider(handler, max_completion_tokens=4096).parse_ingredient_drafts("鸡蛋")
    assert calls[0]["max_completion_tokens"] == 4096


# ── 2. 内联思考文本 ──────────────────────────────────────────────────────


def test_strips_inline_think_block_before_parsing_json() -> None:
    """MiniMax M2.7 系把思考内联进 content；不剥离必然解析失败。"""
    content = (
        "<think>用户买了鸡蛋和青菜，要生成草稿，注意单位。</think>"
        '{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}'
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return _drafts_response(content)

    drafts = _provider(handler).parse_ingredient_drafts("买了两个鸡蛋")
    assert drafts[0].name == "鸡蛋"


def test_strips_multiple_think_blocks() -> None:
    content = (
        "<think>第一段</think><think>第二段</think>"
        '{"drafts": [{"name": "青菜", "quantity": "1", "unit": "把"}]}'
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return _drafts_response(content)

    drafts = _provider(handler).parse_ingredient_drafts("买点青菜")
    assert drafts[0].name == "青菜"


def test_ignores_leading_prose_around_json() -> None:
    """厂商在 JSON 前后加解释性文字时也要能解析（兜底取最外层 {...}）。"""
    content = (
        '好的，这是结果：\n'
        '{"drafts": [{"name": "牛奶", "quantity": "1", "unit": "盒"}]}\n'
        '希望有用。'
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return _drafts_response(content)

    drafts = _provider(handler).parse_ingredient_drafts("买牛奶")
    assert drafts[0].name == "牛奶"


# ── 3. 厂商错误码可区分（BUG-013）────────────────────────────────────────


def test_vendor_402_maps_to_quota_exhausted() -> None:
    """余额不足：重试**没有用**，必须与「服务暂时不可用」区分开。"""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            402,
            json={
                "type": "error",
                "error": {
                    "type": "insufficient_balance_error",
                    "message": "insufficient balance (1008)",
                },
            },
        )

    with pytest.raises(AIQuotaExceededError):
        _provider(handler).parse_ingredient_drafts("买鸡蛋")


def test_vendor_401_maps_to_auth_failed() -> None:
    """key 失效：与用户登录状态无关，不能返回 401（那会让前端跳登录页）。"""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401,
            json={"error": {"code": "invalid_api_key", "type": "invalid_api_key", "message": "x"}},
        )

    with pytest.raises(AIAuthError):
        _provider(handler).parse_ingredient_drafts("买鸡蛋")


def test_vendor_402_without_recognisable_type_still_maps_to_quota() -> None:
    """厂商没给结构化类型时，按 HTTP 402 也应判为额度问题。"""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(402, json={"error": {"message": "Payment Required"}})

    with pytest.raises(AIQuotaExceededError):
        _provider(handler).parse_ingredient_drafts("买鸡蛋")


def test_generic_5xx_stays_generic_provider_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": {"message": "boom"}})

    with pytest.raises(AIProviderError):
        _provider(handler).parse_ingredient_drafts("买鸡蛋")


# ── 4. 参数降级阶梯 ──────────────────────────────────────────────────────


def test_degrades_when_max_completion_tokens_is_rejected() -> None:
    """老厂商不认识 max_completion_tokens → 去掉它重试。"""
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        if "max_completion_tokens" in body:
            return httpx.Response(
                400,
                json={"error": {"message": "Unknown parameter: max_completion_tokens"}},
            )
        return _drafts_response('{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}')

    drafts = _provider(handler).parse_ingredient_drafts("买了两个鸡蛋")
    assert len(calls) == 2
    assert "max_completion_tokens" not in calls[1]
    assert drafts[0].name == "鸡蛋"


def test_thinking_param_is_only_sent_when_configured() -> None:
    """默认**不发** thinking（各厂商默认行为不同，乱发会被拒）。"""
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return _drafts_response('{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}')

    _provider(handler).parse_ingredient_drafts("鸡蛋")
    assert "thinking" not in calls[0]


def test_configured_thinking_is_dropped_when_vendor_rejects_it() -> None:
    """显式配置了 thinking 但厂商不支持 → 去掉后重试。"""
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        if "thinking" in body:
            return httpx.Response(
                400,
                json={"error": {"message": "Unknown parameter: thinking"}},
            )
        return _drafts_response('{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}')

    drafts = _provider(handler, thinking_type="adaptive").parse_ingredient_drafts("鸡蛋")
    assert len(calls) == 2
    assert calls[0]["thinking"] == {"type": "adaptive"}
    assert "thinking" not in calls[1]
    assert drafts[0].name == "鸡蛋"
