"""库存覆盖率、贪心集合覆盖与可行性校验（C 组，S2-6）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §6.6。
本模块是确定性程序：回答"哪道菜能做成""哪几道菜合起来最能消耗掉库存"。
模型不参与任何计算，结果可逐字节复现、可写进 CI 断言。

四条不变量：
1. 不做任何单位换算（ADR-0002）：只有归一后同一单位的数量才可比较；
2. "缺料"与"单位不一致"是两种状态，不能互相吸收；
3. 过期批次不可用，不进入任何可消耗的集合；
4. 本模块不 import db / models / repositories / services（架构红线），
   临期窗口由调用方以 expiring_window_days 参数传入。
"""

from __future__ import annotations

import heapq
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_CEILING, Decimal
from enum import StrEnum

QUANTUM = Decimal("0.001")


class MatchStatus(StrEnum):
    """单项用料与库存的匹配状态。"""

    SATISFIED = "satisfied"
    PARTIAL = "partial"
    MISSING = "missing"
    UNIT_MISMATCH = "unit_mismatch"
    UNKNOWN = "unknown"
    VAGUE = "vague"


class UnitKind(StrEnum):
    """单位维度。质量与体积是两个维度，不可互相换算。"""

    MASS = "mass"
    VOLUME = "volume"
    COUNT = "count"
    VAGUE = "vague"


@dataclass(frozen=True, slots=True)
class UnitSpec:
    """受控单位词表条目。"""

    kind: UnitKind
    canonical: str
    aliases: tuple[str, ...] = ()


UNIT_SPECS: tuple[UnitSpec, ...] = (
    UnitSpec(UnitKind.MASS, "g", ("克", "公克", "gram", "grams")),
    UnitSpec(UnitKind.MASS, "kg", ("千克", "公斤")),
    UnitSpec(UnitKind.MASS, "斤", ("市斤",)),
    UnitSpec(UnitKind.MASS, "两", ("市两",)),
    UnitSpec(UnitKind.MASS, "oz", ("盎司",)),
    UnitSpec(UnitKind.MASS, "lb", ("磅",)),
    UnitSpec(UnitKind.VOLUME, "mL", ("毫升", "ml", "cc", "milliliter")),
    UnitSpec(UnitKind.VOLUME, "L", ("升", "liter")),
    UnitSpec(UnitKind.VOLUME, "汤匙", ("大勺", "汤勺", "tbsp", "tablespoon")),
    UnitSpec(UnitKind.VOLUME, "茶匙", ("小勺", "tsp", "teaspoon")),
    UnitSpec(UnitKind.VOLUME, "杯", ("cup",)),
    UnitSpec(UnitKind.VOLUME, "fl oz", ("液体盎司",)),
    UnitSpec(UnitKind.COUNT, "个", ("只", "颗", "枚", "头")),
    UnitSpec(UnitKind.COUNT, "根", ()),
    UnitSpec(UnitKind.COUNT, "瓣", ()),
    UnitSpec(UnitKind.COUNT, "片", ()),
    UnitSpec(UnitKind.COUNT, "棵", ()),
    UnitSpec(UnitKind.COUNT, "块", ()),
    UnitSpec(UnitKind.COUNT, "把", ()),
    UnitSpec(UnitKind.COUNT, "袋", ("包",)),
    UnitSpec(UnitKind.COUNT, "盒", ()),
    UnitSpec(UnitKind.COUNT, "瓶", ()),
    UnitSpec(UnitKind.COUNT, "份", ()),
)

VAGUE_UNITS: frozenset[str] = frozenset(
    {"适量", "少许", "少量", "若干", "一撮", "酌量", "按口味", "随意"}
)


def _build_lookup() -> dict[str, UnitSpec]:
    lookup: dict[str, UnitSpec] = {}
    for spec in UNIT_SPECS:
        lookup[spec.canonical.casefold()] = spec
        for alias in spec.aliases:
            lookup[alias.casefold()] = spec
    return lookup


_UNIT_LOOKUP = _build_lookup()


def normalize_unit(unit: str) -> tuple[UnitKind, str]:
    """把单位文本归一到受控词表，返回 (维度, 规范单位)。

    只做同义写法归一，不做量级换算：市斤不是千克、两不是克（ADR-0002）。
    """
    text = unicodedata.normalize("NFKC", unit).strip()
    if not text:
        return UnitKind.VAGUE, ""
    if text in VAGUE_UNITS:
        return UnitKind.VAGUE, text
    spec = _UNIT_LOOKUP.get(text.casefold())
    if spec is None:
        return UnitKind.VAGUE, text
    return spec.kind, spec.canonical


@dataclass(frozen=True, slots=True)
class InventoryLot:
    """一条库存批次。"""

    inventory_item_id: str
    ingredient_key: str
    quantity: Decimal
    unit: str
    expiry_date: date | None = None


@dataclass(frozen=True, slots=True)
class Requirement:
    """一道菜的一项用料。"""

    display_name: str
    ingredient_key: str | None
    quantity: Decimal
    unit: str
    optional: bool = False


@dataclass(frozen=True, slots=True)
class RecipeCard:
    """参与覆盖率计算的菜谱视图（与 ORM 解耦，便于单测）。"""

    recipe_id: str
    name: str
    servings: int
    estimated_minutes: int
    category: str
    requirements: tuple[Requirement, ...]


@dataclass(frozen=True, slots=True)
class ResourcePool:
    """某食材在某单位下的可用总量。"""

    ingredient_key: str
    unit: str
    quantity: Decimal


@dataclass(frozen=True, slots=True)
class PantryIndex:
    """按 (食材, 单位) 归并后的可用库存索引。"""

    pools: dict[tuple[str, str], ResourcePool]
    units_by_key: dict[str, tuple[str, ...]]

    def available(self, ingredient_key: str, canonical_unit: str) -> Decimal:
        """某食材在某单位下的可用量，没有则返回 0。"""
        pool = self.pools.get((ingredient_key, canonical_unit))
        return pool.quantity if pool is not None else Decimal(0)


def build_pantry_index(lots: Iterable[InventoryLot], *, today: date) -> PantryIndex:
    """构造可用库存索引，过期批次直接剔除。"""
    pools: dict[tuple[str, str], ResourcePool] = {}
    for lot in lots:
        if lot.expiry_date is not None and lot.expiry_date < today:
            continue
        _, canonical = normalize_unit(lot.unit)
        if canonical == "":
            continue
        key = (lot.ingredient_key, canonical)
        current = pools.get(key)
        quantity = lot.quantity.quantize(QUANTUM)
        if current is None:
            pools[key] = ResourcePool(lot.ingredient_key, canonical, quantity)
        else:
            pools[key] = ResourcePool(
                current.ingredient_key,
                current.unit,
                (current.quantity + quantity).quantize(QUANTUM),
            )
    units_by_key: dict[str, tuple[str, ...]] = {}
    for ingredient_key, canonical in pools:
        units = set(units_by_key.get(ingredient_key, ()))
        units.add(canonical)
        units_by_key[ingredient_key] = tuple(sorted(units))
    return PantryIndex(pools=pools, units_by_key=units_by_key)


@dataclass(frozen=True, slots=True)
class MatchOutcome:
    """一次用料匹配的结果。"""

    status: MatchStatus
    required_quantity: Decimal
    available_quantity: Decimal
    inventory_units: tuple[str, ...]
    shortfall: Decimal
    inventory_item_ids: tuple[str, ...]


def match_requirement(
    requirement: Requirement,
    index: PantryIndex,
    *,
    lots_by_key: Mapping[str, Sequence[InventoryLot]] | None = None,
) -> MatchOutcome:
    """判定一项用料能否从库存中确定性地取得。"""
    required = requirement.quantity.quantize(QUANTUM)
    key = requirement.ingredient_key
    if key is None:
        return MatchOutcome(MatchStatus.UNKNOWN, required, Decimal(0), (), required, ())
    stock_units = index.units_by_key.get(key, ())
    if not stock_units:
        return MatchOutcome(MatchStatus.MISSING, required, Decimal(0), (), required, ())

    kind, canonical = normalize_unit(requirement.unit)
    if kind is UnitKind.VAGUE:
        return MatchOutcome(MatchStatus.VAGUE, required, Decimal(0), (), Decimal(0), ())

    available = index.available(key, canonical)
    item_ids: tuple[str, ...] = ()
    if lots_by_key is not None:
        item_ids = tuple(
            lot.inventory_item_id
            for lot in lots_by_key.get(key, ())
            if normalize_unit(lot.unit)[1] == canonical
        )
    if (key, canonical) not in index.pools:
        return MatchOutcome(
            MatchStatus.UNIT_MISMATCH, required, Decimal(0), stock_units, required, ()
        )
    if available >= required:
        return MatchOutcome(
            MatchStatus.SATISFIED, required, available, (canonical,), Decimal(0), item_ids
        )
    return MatchOutcome(
        MatchStatus.PARTIAL,
        required,
        available,
        (canonical,),
        (required - available).quantize(QUANTUM),
        item_ids,
    )


@dataclass(frozen=True, slots=True)
class Cookability:
    """一道菜"能不能做成"的确定性判定结果。"""

    recipe_id: str
    cookable: bool
    fully_covered: bool
    outcomes: tuple[tuple[Requirement, MatchOutcome], ...]
    blocking_reasons: tuple[str, ...]
    warnings: tuple[str, ...]
    missing: tuple[Requirement, ...]
    unit_mismatches: tuple[Requirement, ...]


def evaluate_cookability(
    card: RecipeCard,
    index: PantryIndex,
    *,
    lots_by_key: Mapping[str, Sequence[InventoryLot]] | None = None,
) -> Cookability:
    """判定一道菜能否做成（规则与 ADR-0002 一致，不做单位换算）。"""
    outcomes: list[tuple[Requirement, MatchOutcome]] = []
    blocking: list[str] = []
    warnings: list[str] = []
    missing: list[Requirement] = []
    mismatches: list[Requirement] = []
    required_gap = False

    for requirement in card.requirements:
        outcome = match_requirement(requirement, index, lots_by_key=lots_by_key)
        outcomes.append((requirement, outcome))
        status = outcome.status
        if status in (MatchStatus.MISSING, MatchStatus.PARTIAL):
            if not requirement.optional:
                required_gap = True
                missing.append(requirement)
        elif status is MatchStatus.UNIT_MISMATCH:
            if requirement.optional:
                warnings.append(f"可选用料「{requirement.display_name}」单位不一致，已跳过")
            else:
                mismatches.append(requirement)
                blocking.append(
                    f"用料「{requirement.display_name}」需要「{requirement.unit}」，"
                    f"库存记为「{'/'.join(outcome.inventory_units)}」，MVP 不做换算"
                )
        elif status is MatchStatus.UNKNOWN:
            if requirement.optional:
                warnings.append(f"可选用料「{requirement.display_name}」无法归一到食材目录")
            else:
                blocking.append(f"用料「{requirement.display_name}」无法归一到食材目录")
        elif status is MatchStatus.VAGUE and not requirement.optional:
            warnings.append(
                f"用料「{requirement.display_name}」数量含糊（{requirement.unit}），不参与比较"
            )

    return Cookability(
        recipe_id=card.recipe_id,
        cookable=not blocking,
        fully_covered=not blocking and not required_gap,
        outcomes=tuple(outcomes),
        blocking_reasons=tuple(blocking),
        warnings=tuple(warnings),
        missing=tuple(missing),
        unit_mismatches=tuple(mismatches),
    )


@dataclass(frozen=True, slots=True)
class PantryElement:
    """覆盖问题中的一个"元素"：一种可被消耗的库存食材。"""

    ingredient_key: str
    weight: Decimal


def build_universe(
    lots: Iterable[InventoryLot],
    *,
    today: date,
    expiring_window_days: int,
    expiring_weight: Decimal = Decimal("3"),
) -> dict[str, PantryElement]:
    """构造覆盖问题的元素集：过期剔除、临期加权、同食材合并。"""
    horizon = today.toordinal() + expiring_window_days
    weights: dict[str, Decimal] = {}
    for lot in lots:
        if lot.expiry_date is not None and lot.expiry_date < today:
            continue
        weight = Decimal("1")
        if lot.expiry_date is not None and lot.expiry_date.toordinal() <= horizon:
            weight = expiring_weight
        current = weights.get(lot.ingredient_key, Decimal(0))
        weights[lot.ingredient_key] = max(current, weight)
    return {
        key: PantryElement(ingredient_key=key, weight=weight) for key, weight in weights.items()
    }


def coverage_sets(
    cards: Iterable[RecipeCard],
    index: PantryIndex,
) -> dict[str, dict[str, Decimal]]:
    """算出每道菜"真正能消耗掉"的元素及其贡献比例。"""
    sets: dict[str, dict[str, Decimal]] = {}
    for card in cards:
        contributions: dict[str, Decimal] = {}
        for requirement in card.requirements:
            if requirement.optional:
                continue
            outcome = match_requirement(requirement, index)
            if outcome.status not in (MatchStatus.SATISFIED, MatchStatus.PARTIAL):
                continue
            key = requirement.ingredient_key
            if key is None:
                continue
            ratio = Decimal("1")
            if outcome.status is MatchStatus.PARTIAL and requirement.quantity > 0:
                ratio = (outcome.available_quantity / requirement.quantity).quantize(QUANTUM)
            if ratio > contributions.get(key, Decimal(0)):
                contributions[key] = ratio
        sets[card.recipe_id] = contributions
    return sets


def _gain(
    contributions: Mapping[str, Decimal],
    elements: Mapping[str, PantryElement],
    covered: Mapping[str, Decimal],
) -> Decimal:
    """一道菜在当前已覆盖集合上的加权边际增益。"""
    total = Decimal(0)
    for key, ratio in contributions.items():
        element = elements.get(key)
        if element is None:
            continue
        delta = ratio - covered.get(key, Decimal(0))
        if delta > 0:
            total += element.weight * delta
    return total.quantize(QUANTUM)


def coverage_score(
    recipe_ids: Iterable[str],
    sets: Mapping[str, Mapping[str, Decimal]],
    elements: Mapping[str, PantryElement],
) -> Decimal:
    """一组菜谱的加权覆盖度（每个元素最多计一次）。"""
    covered: dict[str, Decimal] = {}
    for recipe_id in recipe_ids:
        for key, ratio in sets.get(recipe_id, {}).items():
            covered[key] = max(covered.get(key, Decimal(0)), ratio)
    total = Decimal(0)
    for key, ratio in covered.items():
        element = elements.get(key)
        if element is not None and ratio > 0:
            total += element.weight
    return total.quantize(QUANTUM)


def greedy_cover(
    elements: Mapping[str, PantryElement],
    sets: Mapping[str, Mapping[str, Decimal]],
    *,
    k: int,
    allowed_recipe_ids: Sequence[str] | None = None,
) -> list[str]:
    """贪心最大加权覆盖（lazy greedy），同分按 recipe_id 排序保证确定性。"""
    pool = list(allowed_recipe_ids) if allowed_recipe_ids is not None else list(sets)
    if k <= 0 or not pool:
        return []

    covered: dict[str, Decimal] = {}
    heap: list[tuple[Decimal, str]] = []
    for recipe_id in pool:
        gain = _gain(sets.get(recipe_id, {}), elements, covered)
        heap.append((-gain, recipe_id))
    heapq.heapify(heap)

    selected: list[str] = []
    while heap and len(selected) < k:
        stored_neg_gain, recipe_id = heapq.heappop(heap)
        current = _gain(sets.get(recipe_id, {}), elements, covered)
        if -current != stored_neg_gain:
            heapq.heappush(heap, (-current, recipe_id))
            continue
        selected.append(recipe_id)
        for key, ratio in sets.get(recipe_id, {}).items():
            covered[key] = max(covered.get(key, Decimal(0)), ratio)
    return selected


@dataclass(frozen=True, slots=True)
class FeasibilityReport:
    """一组选中菜谱对库存的占用与缺口。"""

    ok: bool
    demand: dict[tuple[str, str], Decimal]
    shortfalls: dict[tuple[str, str], Decimal]


def feasibility(
    recipe_ids: Sequence[str],
    cards: Mapping[str, RecipeCard],
    index: PantryIndex,
) -> FeasibilityReport:
    """检查一组菜谱是否会超用同一批库存。"""
    demand: dict[tuple[str, str], Decimal] = {}
    for recipe_id in recipe_ids:
        card = cards.get(recipe_id)
        if card is None:
            continue
        for requirement in card.requirements:
            if requirement.optional:
                continue
            key = requirement.ingredient_key
            if key is None:
                continue
            kind, canonical = normalize_unit(requirement.unit)
            if kind is UnitKind.VAGUE:
                continue
            available = index.available(key, canonical)
            from_stock = min(requirement.quantity.quantize(QUANTUM), available)
            if from_stock <= 0:
                continue
            pool_key = (key, canonical)
            demand[pool_key] = (demand.get(pool_key, Decimal(0)) + from_stock).quantize(QUANTUM)

    shortfalls: dict[tuple[str, str], Decimal] = {}
    for pool_key, needed in demand.items():
        available = index.available(*pool_key)
        if needed > available:
            shortfalls[pool_key] = (needed - available).quantize(QUANTUM)
    return FeasibilityReport(ok=not shortfalls, demand=demand, shortfalls=shortfalls)


def enforce_feasibility(
    selected: Sequence[str],
    cards: Mapping[str, RecipeCard],
    index: PantryIndex,
    sets: Mapping[str, Mapping[str, Decimal]],
    elements: Mapping[str, PantryElement],
) -> list[str]:
    """剔除会超用库存的菜谱，直到整组可行。"""
    remaining = list(selected)
    while True:
        report = feasibility(remaining, cards, index)
        if report.ok:
            return remaining
        base = coverage_score(remaining, sets, elements)
        victim = min(
            remaining,
            key=lambda rid: (
                base - coverage_score([x for x in remaining if x != rid], sets, elements),
                rid,
            ),
        )
        remaining.remove(victim)


def select_plan(
    cards: Iterable[RecipeCard],
    lots: Iterable[InventoryLot],
    *,
    k: int,
    today: date,
    expiring_window_days: int,
) -> tuple[list[str], dict[str, Cookability]]:
    """选出 k 道菜，返回 (菜谱 id 列表, 每道菜的可做成判定)。"""
    card_list = list(cards)
    card_map = {card.recipe_id: card for card in card_list}
    index = build_pantry_index(lots, today=today)
    cookability = {card.recipe_id: evaluate_cookability(card, index) for card in card_list}
    feasible = [card.recipe_id for card in card_list if cookability[card.recipe_id].cookable]
    elements = build_universe(lots, today=today, expiring_window_days=expiring_window_days)
    sets = coverage_sets(card_list, index)
    selected = greedy_cover(elements, sets, k=k, allowed_recipe_ids=feasible)
    selected = enforce_feasibility(selected, card_map, index, sets, elements)
    return selected, cookability


def percentile(values: Sequence[int], q: Decimal) -> Decimal:
    """最近秩法百分位，避免浮点。"""
    if not values:
        return Decimal(0)
    ordered = sorted(values)
    rank = (q * Decimal(len(ordered))).to_integral_value(rounding=ROUND_CEILING)
    index = min(max(int(rank), 1), len(ordered))
    return Decimal(ordered[index - 1])
