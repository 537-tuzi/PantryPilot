"""Business Validator：模型输出进入业务前的硬规则校验（C 组，S2-5）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §7。
七步校验顺序见 §7.2；本模块只做纯函数判定，不写库、不发请求。
入库草稿的写入由 app/services/ 完成，且必须发生在用户确认之后。

这补齐了 BUG-004 缺失的「过敏原/忌口硬校验」服务端一环：命中即硬失败，
不可协商，错误带有 details.conflicts 供前端展示。
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from app.ai.contracts import IngredientDraft
from app.ai.coverage import UnitKind, normalize_unit
from app.core.errors import AIOutputInvalidError, ValidationError

MAX_UNCERTAINTY_CHARS = 200
MAX_UNCERTAINTIES = 10


@dataclass(frozen=True, slots=True)
class AllergenConflict:
    """一处过敏原/忌口命中。"""

    allergen: str
    source: str
    """命中的来源：菜谱名、用料名或偏好项。"""


@dataclass(frozen=True, slots=True)
class ValidationOutcome:
    """一次校验的结果。"""

    drafts: tuple[IngredientDraft, ...]
    """通过校验的草稿（已补齐服务端追加的 uncertainties）。"""
    warnings: tuple[str, ...]
    """非致命的提醒，展示给用户。"""
    conflicts: tuple[AllergenConflict, ...]
    """硬失败：过敏原/忌口命中。必须为空，否则整个请求被拒。"""


def normalize_name(value: str) -> str:
    """食材名的比较用归一：NFKC + 去空白 + 大小写折叠。"""
    return unicodedata.normalize("NFKC", value).strip().casefold()


def check_allergens(
    ingredients: list[tuple[str, str]],
    allergens: list[str],
    disliked: list[str] | None = None,
) -> tuple[AllergenConflict, ...]:
    """过敏原与忌口的硬规则比对（R10）。

    按归一后的名称做**精确匹配**：不做语义相似匹配。「花生」与「花生酱」
    是不是同一个东西必须由数据侧（目录别名/配料表）解决，不在这里猜。
    """
    blocked: dict[str, str] = {}
    for item in allergens:
        blocked[normalize_name(item)] = item
    for item in disliked or []:
        blocked.setdefault(normalize_name(item), item)

    conflicts: list[AllergenConflict] = []
    for name, source in ingredients:
        hit = blocked.get(normalize_name(name))
        if hit is not None:
            conflicts.append(AllergenConflict(allergen=hit, source=source))
    return tuple(conflicts)


def validate_drafts(
    drafts: list[IngredientDraft],
    *,
    today: date,
    catalog_names: set[str] | None = None,
    allergens: list[str] | None = None,
    disliked: list[str] | None = None,
) -> ValidationOutcome:
    """校验录入通道的草稿批次（规则编号见 §7.4）。

    返回的 drafts 已补齐服务端追加的 uncertainties；调用方不得绕过本函数直接落库。
    """
    warnings: list[str] = []
    normalized_drafts: list[IngredientDraft] = []

    for draft in drafts:
        extra_notes: list[str] = []

        # R2：数量必须为正。
        if draft.quantity is not None and draft.quantity <= 0:
            raise AIOutputInvalidError("模型输出的数量必须大于 0")

        # R3：单位归一；不在词表内只记 warning，不失败。
        if draft.unit is not None:
            kind, canonical = normalize_unit(draft.unit)
            if kind is UnitKind.VAGUE and canonical not in ("适量", "少许", "少量"):
                warnings.append(
                    f"「{draft.name}」的单位「{draft.unit}」不在受控词表内，已按原文保留"
                )
            elif canonical:
                draft = draft.model_copy(update={"unit": canonical})

        # R4：过去日期不失败，但要提醒。
        if draft.expiry_date is not None and draft.expiry_date < today:
            warnings.append(f"「{draft.name}」的到期日 {draft.expiry_date} 已过期，请确认")

        # R5/R6：留空的字段必须有说明，否则是「静默留空」而非「标记待确认」。
        if draft.quantity is None:
            extra_notes.append("数量未明确，待确认")
        if draft.expiry_date is None and draft.purchase_date is None:
            extra_notes.append("日期未明确，待确认")

        # R7：uncertainties 长度与条数上限。
        notes = list(draft.uncertainties)
        if len(notes) > MAX_UNCERTAINTIES:
            raise AIOutputInvalidError("模型输出的 uncertainties 条数超过上限")
        for note in notes:
            if len(note) > MAX_UNCERTAINTY_CHARS:
                raise AIOutputInvalidError("模型输出的 uncertainties 单条过长")

        # S3 录入通道：不在目录不失败，只标记。
        if catalog_names is not None and normalize_name(draft.name) not in {
            normalize_name(name) for name in catalog_names
        }:
            extra_notes.append("不在食材目录，将以自由文本保存")

        merged = notes + [note for note in extra_notes if note not in notes]
        normalized_drafts.append(draft.model_copy(update={"uncertainties": merged}))

    # R10：过敏原/忌口硬失败。
    conflicts = check_allergens(
        [(draft.name, draft.name) for draft in normalized_drafts],
        allergens or [],
        disliked,
    )
    if conflicts:
        raise ValidationError(
            "命中过敏原或忌口，本次不生成录入草稿",
            details={
                "conflicts": [
                    {"allergen": item.allergen, "source": item.source} for item in conflicts
                ]
            },
        )

    return ValidationOutcome(
        drafts=tuple(normalized_drafts),
        warnings=tuple(warnings),
        conflicts=conflicts,
    )


def validate_meal_plan_allergens(
    recipes: list[tuple[str, list[str]]],
    *,
    allergens: list[str],
    disliked: list[str] | None = None,
) -> tuple[AllergenConflict, ...]:
    """校验膳食计划的过敏原/忌口硬规则（R10，规划通道）。

    recipes 是 (菜名, [用料名...]) 列表。返回冲突元组；非空即应硬失败，
    由服务层转成 400 VALIDATION_ERROR + details.conflicts。
    这补齐 BUG-004：命中过敏原的菜谱不得建草稿、更不得确认扣减。
    """
    ingredients: list[tuple[str, str]] = []
    for recipe_name, ingredient_names in recipes:
        ingredients.append((recipe_name, f"菜谱：{recipe_name}"))
        for name in ingredient_names:
            ingredients.append((name, f"用料：{name}（{recipe_name}）"))
    return check_allergens(ingredients, allergens, disliked)


def canonical_quantity(value: Decimal) -> Decimal:
    """把数量量化到 NUMERIC(12,3) 对应的精度。"""
    return value.quantize(Decimal("0.001"))
