"""OpenAI 兼容 Provider 的契约测试（C 组，L2 mock 层）。

不依赖数据库、不发真实网络请求；CI 可直接跑。
覆盖：正常解析、代码围栏、错误映射、非法输出、软校验降级。
"""

from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from uuid import uuid4

import httpx
import pytest

from app.ai.factory import build_provider
from app.ai.provider import (
    InventoryContextItem,
    MealPlanContext,
)
from app.ai.providers import OpenAICompatibleProvider
from app.core.errors import (
    AIAuthError,
    AIOutputInvalidError,
    AIProviderError,
    AIQuotaExceededError,
    AITimeoutError,
    RateLimitedError,
)


def _provider(handler) -> OpenAICompatibleProvider:
    client = httpx.Client(
        transport=httpx.MockTransport(handler),
        base_url="https://mock.local/v1",
        headers={"Authorization": "Bearer test"},
    )
    return OpenAICompatibleProvider(
        base_url="https://mock.local/v1",
        api_key="test",
        model="test-model",
        client=client,
    )


def _chat_response(content: str) -> httpx.Response:
    body = {"choices": [{"message": {"content": content}}]}
    return httpx.Response(200, json=body)


def test_parse_ingredient_drafts_happy_path() -> None:
    payload = {
        "drafts": [
            {
                "name": "鸡蛋",
                "quantity": "2",
                "unit": "个",
                "expiry_date": "2026-12-10",
                "uncertainties": [],
            }
        ]
    }
    provider = _provider(lambda request: _chat_response(json.dumps(payload, ensure_ascii=False)))
    drafts = provider.parse_ingredient_drafts("买了 2 个鸡蛋")
    assert len(drafts) == 1
    assert drafts[0].name == "鸡蛋"
    assert drafts[0].quantity == Decimal("2")
    assert drafts[0].expiry_date == date(2026, 12, 10)


def test_parse_ingredient_drafts_accepts_markdown_fence() -> None:
    payload = {"drafts": [{"name": "牛奶", "quantity": "1", "unit": "盒"}]}
    content = "```json\n" + json.dumps(payload, ensure_ascii=False) + "\n```"
    provider = _provider(lambda request: _chat_response(content))
    drafts = provider.parse_ingredient_drafts("一盒牛奶")
    assert drafts[0].name == "牛奶"


def test_generate_meal_plan_happy_path() -> None:
    payload = {
        "title": "今日食谱",
        "recipes": [
            {
                "name": "番茄炒蛋",
                "servings": 2,
                "estimated_minutes": 20,
                "ingredients": [{"name": "鸡蛋", "quantity": "2", "unit": "个"}],
                "steps": ["打蛋", "翻炒"],
            }
        ],
        "constraint_notes": ["少油"],
    }
    provider = _provider(lambda request: _chat_response(json.dumps(payload, ensure_ascii=False)))
    context = MealPlanContext(
        plan_date=date(2026, 12, 3),
        meals=2,
        servings=2,
        max_cooking_minutes=30,
        use_expiring_first=True,
        note=None,
        inventory=[
            InventoryContextItem(
                id=uuid4(),
                display_name="鸡蛋",
                quantity=Decimal("6"),
                unit="个",
                expiry_date=date(2026, 12, 10),
                status="normal",
            )
        ],
        preferences=None,
    )
    plan = provider.generate_meal_plan(context)
    assert plan.title == "今日食谱"
    assert plan.recipes[0].name == "番茄炒蛋"
    assert plan.recipes[0].ingredients[0].quantity == Decimal("2")


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (429, RateLimitedError),
        (504, AITimeoutError),
        (500, AIProviderError),
        # 401 是「模型服务商的 key 失效」，与用户登录状态无关 → 专属错误码（BUG-013）
        (401, AIAuthError),
        (402, AIQuotaExceededError),
    ],
)
def test_http_errors_are_mapped(status: int, expected: type[Exception]) -> None:
    provider = _provider(lambda request: httpx.Response(status, json={"error": "x"}))
    with pytest.raises(expected):
        provider.parse_ingredient_drafts("鸡蛋")


def test_timeout_is_mapped() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    provider = _provider(handler)
    with pytest.raises(AITimeoutError):
        provider.parse_ingredient_drafts("鸡蛋")


def test_malformed_json_raises_output_invalid() -> None:
    provider = _provider(lambda request: _chat_response("not json"))
    with pytest.raises(AIOutputInvalidError):
        provider.parse_ingredient_drafts("鸡蛋")


def test_schema_violation_raises_output_invalid() -> None:
    payload = {"drafts": [{"name": "", "quantity": "-1"}]}
    provider = _provider(lambda request: _chat_response(json.dumps(payload)))
    with pytest.raises(AIOutputInvalidError):
        provider.parse_ingredient_drafts("鸡蛋")


def test_factory_returns_none_when_not_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.ai.factory.settings.llm_api_key", "")
    assert build_provider() is None
