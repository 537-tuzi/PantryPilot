"""AI draft endpoints with a fake provider. No real model calls are made."""

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.contracts import IngredientDraft, MealPlan, RecipeCandidate, RecipeIngredient
from app.core.errors import AIProviderError
from app.models.ingredient import IngredientCatalog
from app.models.inventory import InventoryTransaction
from app.models.meal_plan import MealPlan as MealPlanModel

MEAL_PLAN_PAYLOAD = {
    "plan_date": "2026-12-03",
    "meals": 2,
    "servings": 2,
    "use_expiring_first": True,
}


class FakeAIProvider:
    name = "fake"
    prompt_version = "test-v1"

    def parse_ingredient_drafts(self, text: str) -> list[IngredientDraft]:
        return [
            IngredientDraft(
                name="鸡蛋",
                quantity=Decimal("2"),
                unit="个",
                purchase_date=date(2026, 12, 3),
                expiry_date=date(2026, 12, 10),
                uncertainties=[],
            )
        ]

    def generate_meal_plan(self, context: object) -> MealPlan:
        return MealPlan(
            title="测试膳食计划",
            recipes=[
                RecipeCandidate(
                    name="番茄炒蛋",
                    servings=2,
                    estimated_minutes=20,
                    ingredients=[
                        RecipeIngredient(name="鸡蛋", quantity=Decimal("2"), unit="个"),
                        RecipeIngredient(name="牛奶", quantity=Decimal("1"), unit="盒"),
                    ],
                    steps=["打蛋", "翻炒"],
                )
            ],
            missing_items=[],
            constraint_notes=["少油"],
            warnings=["测试提醒"],
        )


def register(client: TestClient) -> str:
    suffix = uuid4().hex[:10]
    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": f"ai_{suffix}",
            "email": f"ai_{suffix}@example.com",
            "password": "StrongPassword1",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["access_token"]


def authorization(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def create_inventory(
    client: TestClient, token: str, name: str = "鸡蛋", quantity: str = "6.000", unit: str = "个"
) -> dict[str, object]:
    response = client.post(
        "/api/v1/inventory",
        headers=authorization(token),
        json={"display_name": name, "quantity": quantity, "unit": unit},
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def fake_provider(monkeypatch: pytest.MonkeyPatch) -> FakeAIProvider:
    provider = FakeAIProvider()
    monkeypatch.setattr("app.services.ai_service.get_ai_provider", lambda: provider)
    return provider


def test_ingredient_drafts_return_schema_without_inventory_side_effects(
    client: TestClient, db_session: Session, fake_provider: FakeAIProvider
) -> None:
    token = register(client)
    create_inventory(client, token)
    before = db_session.scalar(select(func.count()).select_from(InventoryTransaction))

    response = client.post(
        "/api/v1/ai/ingredient-drafts",
        headers=authorization(token),
        json={"text": "买了 2 个鸡蛋"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["provider"] == "fake"
    assert body["requires_confirmation"] is True
    assert body["drafts"][0]["name"] == "鸡蛋"
    assert body["drafts"][0]["quantity"] == "2.000"
    assert body["drafts"][0]["in_catalog"] is False
    after = db_session.scalar(select(func.count()).select_from(InventoryTransaction))
    assert after == before


def test_ingredient_drafts_mark_catalog_matches(
    client: TestClient, db_session: Session, fake_provider: FakeAIProvider
) -> None:
    existing = db_session.scalar(
        select(IngredientCatalog).where(IngredientCatalog.canonical_name == "鸡蛋")
    )
    if existing is None:
        db_session.add(IngredientCatalog(canonical_name="鸡蛋", category="蛋类", default_unit="个"))
        db_session.flush()
    token = register(client)

    response = client.post(
        "/api/v1/ai/ingredient-drafts",
        headers=authorization(token),
        json={"text": "买了 2 个鸡蛋"},
    )

    assert response.status_code == 200, response.text
    assert response.json()["drafts"][0]["in_catalog"] is True


def test_meal_plan_draft_is_persisted_without_deducting_inventory(
    client: TestClient, db_session: Session, fake_provider: FakeAIProvider
) -> None:
    token = register(client)
    item = create_inventory(client, token)
    before = db_session.scalar(select(func.count()).select_from(InventoryTransaction))

    response = client.post(
        "/api/v1/ai/meal-plans",
        headers=authorization(token),
        json=MEAL_PLAN_PAYLOAD,
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "draft"
    assert body["ai_provider"] == "fake"
    assert body["requires_confirmation"] is True
    assert body["constraint_notes"] == ["少油"]
    assert body["warnings"] == ["测试提醒"]

    detail = client.get(f"/api/v1/meal-plans/{body['id']}", headers=authorization(token))
    assert detail.status_code == 200, detail.text
    ingredients = detail.json()["items"][0]["ingredients"]
    egg = next(entry for entry in ingredients if entry["display_name"] == "鸡蛋")
    milk = next(entry for entry in ingredients if entry["display_name"] == "牛奶")
    assert egg["inventory_item_id"] == item["id"]
    assert egg["is_missing"] is False
    assert milk["inventory_item_id"] is None
    assert milk["is_missing"] is True

    inventory = client.get("/api/v1/inventory", headers=authorization(token)).json()
    assert inventory["items"][0]["quantity"] == item["quantity"]
    after = db_session.scalar(select(func.count()).select_from(InventoryTransaction))
    assert after == before


def test_meal_plan_idempotency_key_replays_same_draft(
    client: TestClient, db_session: Session, fake_provider: FakeAIProvider
) -> None:
    token = register(client)
    key = str(uuid4())
    headers = {**authorization(token), "Idempotency-Key": key}
    before = db_session.scalar(select(func.count()).select_from(MealPlanModel))

    first = client.post("/api/v1/ai/meal-plans", headers=headers, json=MEAL_PLAN_PAYLOAD)
    second = client.post("/api/v1/ai/meal-plans", headers=headers, json=MEAL_PLAN_PAYLOAD)

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert first.json()["id"] == second.json()["id"]
    after = db_session.scalar(select(func.count()).select_from(MealPlanModel))
    assert after == before + 1

    # 幂等重放必须与首次返回**逐字节一致**（ADR-0002 对 confirm 的同一条要求）：
    # 模型的告警与约束说明要一并回放，否则用户重试后拿到的草稿**少了风险提示**
    # （台账 BUG-014）。
    assert first.json()["warnings"] == ["测试提醒"], first.text
    assert first.json()["constraint_notes"] == ["少油"], first.text
    assert second.json()["warnings"] == first.json()["warnings"], second.text
    assert second.json()["constraint_notes"] == first.json()["constraint_notes"], second.text

    detail = client.get(f"/api/v1/meal-plans/{first.json()['id']}", headers=authorization(token))
    assert detail.status_code == 200, detail.text
    # 内部存储字段不对外暴露
    assert "_idempotency_key" not in detail.json()["request_constraints"]
    assert "_ai_warnings" not in detail.json()["request_constraints"]
    assert "_ai_constraint_notes" not in detail.json()["request_constraints"]


def test_meal_plan_rejects_invalid_idempotency_key(
    client: TestClient, fake_provider: FakeAIProvider
) -> None:
    token = register(client)

    response = client.post(
        "/api/v1/ai/meal-plans",
        headers={**authorization(token), "Idempotency-Key": "not-a-uuid"},
        json=MEAL_PLAN_PAYLOAD,
    )

    assert response.status_code == 400
    assert response.json()["code"] == "VALIDATION_ERROR"


def test_meal_plan_with_allergen_or_disliked_ingredient_is_rejected(
    client: TestClient, db_session: Session, fake_provider: FakeAIProvider
) -> None:
    token = register(client)
    preference = client.put(
        "/api/v1/users/me/preferences",
        headers=authorization(token),
        json={
            "dietary_preferences": [],
            "allergens": ["牛奶"],
            "disliked_ingredients": ["鸡蛋"],
            "default_servings": 2,
            "default_budget": "100.00",
            "default_cooking_minutes": 30,
        },
    )
    assert preference.status_code == 200, preference.text
    before = db_session.scalar(select(func.count()).select_from(MealPlanModel))

    response = client.post(
        "/api/v1/ai/meal-plans",
        headers=authorization(token),
        json=MEAL_PLAN_PAYLOAD,
    )

    assert response.status_code == 400, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR"
    assert {item["allergen"] for item in body["details"]["conflicts"]} == {"牛奶", "鸡蛋"}
    after = db_session.scalar(select(func.count()).select_from(MealPlanModel))
    assert after == before


def test_ai_meal_plan_can_be_confirmed_end_to_end(
    client: TestClient, fake_provider: FakeAIProvider
) -> None:
    token = register(client)
    item = create_inventory(client, token, "鸡蛋", "6.000", "个")
    plan = client.post(
        "/api/v1/ai/meal-plans",
        headers=authorization(token),
        json=MEAL_PLAN_PAYLOAD,
    ).json()
    detail = client.get(f"/api/v1/meal-plans/{plan['id']}", headers=authorization(token)).json()
    egg = next(
        entry for entry in detail["items"][0]["ingredients"] if entry["display_name"] == "鸡蛋"
    )

    response = client.post(
        f"/api/v1/meal-plans/{plan['id']}/confirm",
        headers={**authorization(token), "Idempotency-Key": str(uuid4())},
        json={
            "items": [
                {
                    "meal_plan_ingredient_id": egg["id"],
                    "inventory_item_id": item["id"],
                    "actual_quantity": "2.000",
                    "unit": "个",
                }
            ]
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "confirmed"
    inventory = client.get("/api/v1/inventory", headers=authorization(token)).json()
    assert inventory["items"][0]["quantity"] == "4.000"
    confirmed = client.get(f"/api/v1/meal-plans/{plan['id']}", headers=authorization(token)).json()
    assert confirmed["status"] == "confirmed"


def test_meal_plan_detail_is_user_scoped(client: TestClient, fake_provider: FakeAIProvider) -> None:
    owner_token = register(client)
    create_inventory(client, owner_token)
    plan = client.post(
        "/api/v1/ai/meal-plans",
        headers=authorization(owner_token),
        json=MEAL_PLAN_PAYLOAD,
    ).json()

    other_token = register(client)
    response = client.get(f"/api/v1/meal-plans/{plan['id']}", headers=authorization(other_token))

    assert response.status_code == 404
    assert response.json()["code"] == "RESOURCE_NOT_FOUND"


def test_ai_returns_502_when_provider_is_not_configured(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.services.ai_service.get_ai_provider", lambda: None)
    token = register(client)

    response = client.post(
        "/api/v1/ai/ingredient-drafts",
        headers=authorization(token),
        json={"text": "买了 2 个鸡蛋"},
    )

    assert response.status_code == 502
    # 「本实例没配模型」要**专属**错误码：前端据此给运营者一条能照着做的指引
    # （去 .env 配 LLM_*），而不是让终端用户对着「稍后重试」干等。
    assert response.json()["code"] == "AI_NOT_CONFIGURED"


def test_invalid_meal_plan_output_returns_422(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    class EmptyPlanProvider(FakeAIProvider):
        def generate_meal_plan(self, context: object) -> MealPlan:
            return MealPlan(
                title="",
                recipes=[],
                missing_items=[],
                constraint_notes=[],
                warnings=[],
            )

    monkeypatch.setattr("app.services.ai_service.get_ai_provider", lambda: EmptyPlanProvider())
    token = register(client)

    response = client.post(
        "/api/v1/ai/meal-plans",
        headers=authorization(token),
        json=MEAL_PLAN_PAYLOAD,
    )

    assert response.status_code == 422
    assert response.json()["code"] == "AI_OUTPUT_INVALID"


def test_provider_failure_returns_502(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    class DownProvider(FakeAIProvider):
        def parse_ingredient_drafts(self, text: str) -> list[IngredientDraft]:
            raise AIProviderError("provider is down")

    monkeypatch.setattr("app.services.ai_service.get_ai_provider", lambda: DownProvider())
    token = register(client)

    response = client.post(
        "/api/v1/ai/ingredient-drafts",
        headers=authorization(token),
        json={"text": "买了 2 个鸡蛋"},
    )

    assert response.status_code == 502
    assert response.json()["code"] == "AI_PROVIDER_ERROR"


def test_ai_endpoints_require_authentication(client: TestClient) -> None:
    ingredient = client.post("/api/v1/ai/ingredient-drafts", json={"text": "鸡蛋"})
    plan = client.post("/api/v1/ai/meal-plans", json=MEAL_PLAN_PAYLOAD)

    assert ingredient.status_code == 401
    assert plan.status_code == 401
