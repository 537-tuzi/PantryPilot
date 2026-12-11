"""L1 确定性规则层：覆盖率算法性质测试（C 组，S2-6）。

纯函数、零 DB、零 mock，断言恒真性质：单位归一、缺料/单位不一致分离、
过期剔除、贪心确定性、可行性后校验、边界（空库存/k=0）。
"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from app.ai.coverage import (
    InventoryLot,
    MatchStatus,
    PantryElement,
    RecipeCard,
    Requirement,
    UnitKind,
    build_pantry_index,
    build_universe,
    coverage_score,
    evaluate_cookability,
    feasibility,
    greedy_cover,
    match_requirement,
    normalize_unit,
    percentile,
    select_plan,
)

TODAY = date(2026, 12, 10)


def test_normalize_unit_synonyms_no_conversion() -> None:
    assert normalize_unit("克") == (UnitKind.MASS, "g")
    assert normalize_unit("G") == (UnitKind.MASS, "g")
    assert normalize_unit("毫升") == (UnitKind.VOLUME, "mL")
    # 不做量级换算：斤/两是独立单位
    assert normalize_unit("斤")[1] == "斤"
    assert normalize_unit("两")[1] == "两"
    assert normalize_unit("适量")[0] is UnitKind.VAGUE


def test_expired_lot_excluded_from_index() -> None:
    lots = [
        InventoryLot("1", "egg", Decimal("6"), "个", TODAY - timedelta(days=1)),
        InventoryLot("2", "egg", Decimal("3"), "个", TODAY + timedelta(days=5)),
    ]
    index = build_pantry_index(lots, today=TODAY)
    assert index.available("egg", "个") == Decimal("3")


def test_partial_vs_unit_mismatch_are_distinct() -> None:
    lots = [InventoryLot("1", "milk", Decimal("1"), "盒")]
    index = build_pantry_index(lots, today=TODAY)
    partial = match_requirement(Requirement("牛奶", "milk", Decimal("2"), "盒"), index)
    mismatch = match_requirement(Requirement("牛奶", "milk", Decimal("1"), "mL"), index)
    assert partial.status is MatchStatus.PARTIAL
    assert partial.shortfall == Decimal("1")
    assert mismatch.status is MatchStatus.UNIT_MISMATCH


def test_unknown_ingredient_is_blocking() -> None:
    index = build_pantry_index([], today=TODAY)
    card = RecipeCard(
        "r1",
        "菜",
        2,
        20,
        "主菜",
        (Requirement("未知", None, Decimal("1"), "个"),),
    )
    result = evaluate_cookability(card, index)
    assert not result.cookable
    assert result.blocking_reasons


def test_optional_ingredient_never_blocks() -> None:
    index = build_pantry_index([], today=TODAY)
    card = RecipeCard(
        "r1",
        "菜",
        2,
        20,
        "主菜",
        (Requirement("葱", "scallion", Decimal("1"), "根", optional=True),),
    )
    result = evaluate_cookability(card, index)
    assert result.cookable
    assert not result.missing


def test_greedy_deterministic_and_k_zero() -> None:
    elements = {
        "a": PantryElement("a", Decimal("1")),
        "b": PantryElement("b", Decimal("3")),
    }
    sets = {"r1": {"a": Decimal("1")}, "r2": {"a": Decimal("1"), "b": Decimal("1")}}
    assert greedy_cover(elements, sets, k=0) == []
    first = greedy_cover(elements, sets, k=2)
    second = greedy_cover(elements, sets, k=2)
    assert first == second
    assert coverage_score(first, sets, elements) >= coverage_score(["r1"], sets, elements)


def test_feasibility_detects_overuse() -> None:
    lots = [InventoryLot("1", "egg", Decimal("4"), "个")]
    index = build_pantry_index(lots, today=TODAY)
    cards = {
        "r1": RecipeCard(
            "r1",
            "菜1",
            2,
            20,
            "主菜",
            (Requirement("鸡蛋", "egg", Decimal("3"), "个"),),
        ),
        "r2": RecipeCard(
            "r2",
            "菜2",
            2,
            20,
            "主菜",
            (Requirement("鸡蛋", "egg", Decimal("3"), "个"),),
        ),
    }
    report = feasibility(["r1", "r2"], cards, index)
    assert not report.ok
    assert ("egg", "个") in report.shortfalls


def test_expiring_lot_gets_higher_weight() -> None:
    expiring = InventoryLot("1", "a", Decimal("1"), "个", TODAY + timedelta(days=1))
    normal = InventoryLot("2", "b", Decimal("1"), "个", TODAY + timedelta(days=20))
    universe = build_universe([expiring, normal], today=TODAY, expiring_window_days=3)
    assert universe["a"].weight > universe["b"].weight


def test_select_plan_end_to_end_with_no_cards() -> None:
    selected, cookability = select_plan([], [], k=2, today=TODAY, expiring_window_days=3)
    assert selected == []
    assert cookability == {}


def test_percentile_empty_and_boundaries() -> None:
    assert percentile([], Decimal("0.95")) == Decimal(0)
    assert percentile([10, 20, 30], Decimal("0.5")) == Decimal(20)
