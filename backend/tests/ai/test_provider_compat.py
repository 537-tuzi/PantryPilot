"""Provider 兼容性测试（C 组）：不支持 response_format 的端点要能降档重试。

背景：国产/自建 OpenAI 兼容端点常对 `response_format={"type":"json_object"}`
直接返回 400。真实厂商核验（R-01）前必须保证降档路径可工作，
否则「换一个厂商就 502」。
"""

from __future__ import annotations

import json

import httpx

from app.ai.providers.openai_compatible import OpenAICompatibleProvider


def _provider(handler: object) -> OpenAICompatibleProvider:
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
    )


def test_retries_without_response_format_on_400() -> None:
    """第一次带 response_format 被 400 拒绝，第二次去掉后成功。"""
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        calls.append(body)
        if "response_format" in body:
            return httpx.Response(
                400,
                json={"error": {"message": "Unknown parameter: response_format"}},
            )
        content = '{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}'
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    drafts = _provider(handler).parse_ingredient_drafts("买了两个鸡蛋")
    assert len(calls) == 2
    assert "response_format" in calls[0]
    assert "response_format" not in calls[1]
    assert drafts[0].name == "鸡蛋"


def test_records_structured_mode_and_attempts_for_audit() -> None:
    """审计表要记录本次实际生效的档位与尝试次数。"""

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if "response_format" in body:
            return httpx.Response(400, json={"error": {"message": "response_format unsupported"}})
        content = '{"drafts": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}]}'
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    provider = _provider(handler)
    provider.parse_ingredient_drafts("买了两个鸡蛋")
    assert provider.structured_mode == "prompt_embedded"
    assert provider.attempts == 2
    assert provider.model == "mock-model"


def test_records_json_object_mode_when_first_attempt_succeeds() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        content = '{"drafts": [{"name": "番茄", "quantity": "500", "unit": "g"}]}'
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    provider = _provider(handler)
    provider.parse_ingredient_drafts("买了半斤番茄")
    assert provider.structured_mode == "json_object"
    assert provider.attempts == 1


def test_does_not_retry_on_unrelated_400() -> None:
    """无关的 400（如模型名错）不应盲目重试，直接失败。"""
    calls: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return httpx.Response(400, json={"error": {"message": "model not found"}})

    import pytest

    from app.core.errors import AIProviderError

    with pytest.raises(AIProviderError):
        _provider(handler).parse_ingredient_drafts("买了两个鸡蛋")
    assert len(calls) == 1
