"""AI Provider 接缝。

归属：C 组实现真实 Provider；本文件先由 B 定义接口，供 API / 服务层与 AI 层解耦。
Provider 不接触数据库，只接收服务层整理好的上下文，返回 contracts 中的 Pydantic 模型。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Protocol
from uuid import UUID

from app.ai.contracts import IngredientDraft, MealPlan
from app.ai.usage import TokenUsage


@dataclass(frozen=True)
class InventoryContextItem:
    """AI 生成计划时可用的一个库存批次。"""

    id: UUID
    display_name: str
    quantity: Decimal
    unit: str
    expiry_date: date | None
    status: str


@dataclass(frozen=True)
class PreferenceContext:
    """生成计划时允许外发的用户偏好。"""

    dietary_preferences: list[str]
    allergens: list[str]
    disliked_ingredients: list[str]
    default_servings: int
    default_budget: Decimal
    default_cooking_minutes: int


@dataclass(frozen=True)
class MealPlanContext:
    """一次膳食规划所需的全部只读上下文。"""

    plan_date: date
    meals: int
    servings: int
    max_cooking_minutes: int | None
    use_expiring_first: bool
    note: str | None
    inventory: list[InventoryContextItem]
    preferences: PreferenceContext | None


class AIProvider(Protocol):
    """模型供应商适配接口。真实实现由 C 组提供。"""

    name: str
    prompt_version: str | None
    # 最近一次成功调用的 token 用量；网关没返回时为 None（审计侧记 usage_present=False）
    last_usage: TokenUsage | None

    def parse_ingredient_drafts(self, text: str) -> list[IngredientDraft]:
        """把自然语言解析为待确认的录入草稿，不写数据库。"""
        ...

    def generate_meal_plan(self, context: MealPlanContext) -> MealPlan:
        """生成候选膳食计划，不写数据库、不扣库存。"""
        ...
