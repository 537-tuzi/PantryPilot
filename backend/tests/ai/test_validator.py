"""L1 业务规则层：Business Validator 测试（C 组，S2-5）。

重点验证 BUG-004 缺的过敏原/忌口硬校验，以及 R2~R7 字段规则。
纯函数，零 DB。
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.ai.contracts import IngredientDraft
from app.ai.validator import (
    AllergenConflict,
    canonical_quantity,
    check_allergens,
    normalize_name,
    validate_drafts,
    validate_meal_plan_allergens,
)
from app.core.errors import AIOutputInvalidError, ValidationError

TODAY = date(2026, 12, 10)


def test_normalize_name_nfkc_casefold() -> None:
    assert normalize_name("　花生　") == "花生"
    assert normalize_name("MILK") == "milk"


def test_check_allergens_exact_match() -> None:
    conflicts = check_allergens(
        [("花生", "用料：花生"), ("鸡蛋", "用料：鸡蛋")],
        ["花生"],
    )
    assert conflicts == (AllergenConflict("花生", "用料：花生"),)


def test_check_allergens_no_semantic_guess() -> None:
    # 不做语义相似：「花生酱」不算命中「花生」（由数据侧别名表解决）
    conflicts = check_allergens([("花生酱", "用料")], ["花生"])
    assert conflicts == ()


def test_meal_plan_allergen_is_blocking() -> None:
    """BUG-004 回归：含过敏原的菜必须硬失败。"""
    conflicts = validate_meal_plan_allergens(
        [("宫保鸡丁", ["花生", "鸡肉"]), ("番茄炒蛋", ["鸡蛋"])],
        allergens=["花生"],
    )
    assert len(conflicts) == 1
    assert conflicts[0].allergen == "花生"
    assert "宫保鸡丁" in conflicts[0].source


def test_meal_plan_disliked_is_blocking() -> None:
    conflicts = validate_meal_plan_allergens(
        [("凉拌菜", ["香菜"])], allergens=[], disliked=["香菜"]
    )
    assert conflicts == (AllergenConflict("香菜", "用料：香菜（凉拌菜）"),)


def test_validate_drafts_adds_uncertainties_when_quantity_missing() -> None:
    outcome = validate_drafts([IngredientDraft(name="青菜")], today=TODAY)
    assert any("数量未明确" in note for note in outcome.drafts[0].uncertainties)
    assert any("日期未明确" in note for note in outcome.drafts[0].uncertainties)


def test_validate_drafts_marks_not_in_catalog() -> None:
    outcome = validate_drafts(
        [IngredientDraft(name="自制酱")], today=TODAY, catalog_names={"鸡蛋", "牛奶"}
    )
    assert any("不在食材目录" in note for note in outcome.drafts[0].uncertainties)


def test_validate_drafts_normalizes_unit() -> None:
    outcome = validate_drafts(
        [IngredientDraft(name="牛奶", quantity=Decimal("1"), unit="克")], today=TODAY
    )
    assert outcome.drafts[0].unit == "g"


def test_validate_drafts_expired_date_warns() -> None:
    outcome = validate_drafts(
        [
            IngredientDraft(
                name="酸奶",
                quantity=Decimal("1"),
                unit="盒",
                expiry_date=TODAY - timedelta(days=2),
            )
        ],
        today=TODAY,
    )
    assert any("已过期" in warning for warning in outcome.warnings)


def test_validate_drafts_rejects_non_positive_quantity() -> None:
    with pytest.raises(AIOutputInvalidError):
        validate_drafts([IngredientDraft(name="鸡蛋", quantity=Decimal("0"))], today=TODAY)


def test_validate_drafts_allergen_raises_validation_error_with_details() -> None:
    with pytest.raises(ValidationError) as exc:
        validate_drafts(
            [IngredientDraft(name="花生", quantity=Decimal("1"), unit="g")],
            today=TODAY,
            allergens=["花生"],
        )
    assert exc.value.details["conflicts"][0]["allergen"] == "花生"


def test_canonical_quantity_three_decimals() -> None:
    assert canonical_quantity(Decimal("2.5")) == Decimal("2.500")
