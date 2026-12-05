"""L0 契约层：Pydantic 模型自身的字段约束（C 组，S2-7）。

无模型参与，断言合法样例接受、非法样例拒绝，结构合格率恒为 1.0。
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.ai.contracts import (
    IngredientDraft,
    MealPlan,
    RecipeCandidate,
    RecipeIngredient,
    StorageLocation,
)


def test_ingredient_draft_accepts_valid() -> None:
    draft = IngredientDraft(name="鸡蛋", quantity=Decimal("2"), unit="个")
    assert draft.name == "鸡蛋"
    assert draft.quantity == Decimal("2")
    assert draft.uncertainties == []


def test_ingredient_draft_rejects_empty_name() -> None:
    with pytest.raises(ValidationError):
        IngredientDraft(name="")


def test_ingredient_draft_rejects_too_long_name() -> None:
    with pytest.raises(ValidationError):
        IngredientDraft(name="蛋" * 81)


def test_storage_location_enum() -> None:
    assert (
        IngredientDraft(name="x", storage_location=StorageLocation.COLD).storage_location == "冷藏"
    )
    with pytest.raises(ValidationError):
        IngredientDraft(name="x", storage_location="冷冻室")


def test_meal_plan_accepts_valid() -> None:
    plan = MealPlan(
        title="今日食谱",
        recipes=[
            RecipeCandidate(
                name="番茄炒蛋",
                servings=2,
                estimated_minutes=20,
                ingredients=[RecipeIngredient(name="鸡蛋", quantity=Decimal("2"))],
            )
        ],
    )
    assert plan.title == "今日食谱"
    assert plan.recipes[0].servings == 2


def test_recipe_candidate_rejects_zero_servings() -> None:
    with pytest.raises(ValidationError):
        RecipeCandidate(name="x", servings=0, estimated_minutes=10)


def test_recipe_candidate_rejects_zero_minutes() -> None:
    with pytest.raises(ValidationError):
        RecipeCandidate(name="x", servings=1, estimated_minutes=0)


def test_draft_accepts_dates() -> None:
    draft = IngredientDraft(
        name="牛奶",
        purchase_date=date(2026, 12, 1),
        expiry_date=date(2026, 12, 10),
    )
    assert draft.expiry_date == date(2026, 12, 10)
