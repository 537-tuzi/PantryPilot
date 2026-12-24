"""AI use cases: draft extraction and draft meal-plan persistence.

Hard rule: AI generation never writes inventory and never deducts stock. This module only
persists a ``draft`` meal plan; confirmation remains the explicit, transactional step.
"""

from __future__ import annotations

import logging
import time
from decimal import Decimal
from uuid import UUID

from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.ai.audit import InvocationRecord, prompt_meta, record_invocation_safely, snapshot_of
from app.ai.context import sanitize_text
from app.ai.contracts import IngredientDraft, RecipeIngredient
from app.ai.contracts import MealPlan as AIMealPlan
from app.ai.factory import build_provider
from app.ai.provider import (
    AIProvider,
    InventoryContextItem,
    MealPlanContext,
    PreferenceContext,
)
from app.ai.validator import validate_drafts, validate_meal_plan_allergens
from app.core.errors import (
    AINotConfiguredError,
    AIOutputInvalidError,
    StateConflictError,
    ValidationError,
)
from app.domain.expiry import current_date, inventory_status
from app.models.meal_plan import MealPlan as MealPlanModel
from app.models.meal_plan import MealPlanIngredient, MealPlanItem
from app.repositories.inventory_repository import InventoryRepository
from app.repositories.meal_plan_repository import MealPlanRepository
from app.repositories.preference_repository import PreferenceRepository
from app.schemas.ai import (
    AiIngredientDraftListResponse,
    AiIngredientDraftRequest,
    AiIngredientDraftResponse,
    MealPlanDraftRequest,
    MealPlanDraftResponse,
)

QUANTUM = Decimal("0.001")

logger = logging.getLogger(__name__)


def get_ai_provider() -> AIProvider | None:
    """Return the configured provider.

    LLM 配置不完整时返回 None，端点降级为 502，其余库存/临期功能不受影响。
    """
    return build_provider()


def _string_list(value: object) -> list[str]:
    """把存起来的值安全地读回字符串列表（数据来自 JSONB，可能被外部改过）。"""
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)]


class AIService:
    def __init__(
        self,
        provider: AIProvider | None = None,
        inventory: InventoryRepository | None = None,
        plans: MealPlanRepository | None = None,
        preferences: PreferenceRepository | None = None,
    ) -> None:
        self._provider = provider if provider is not None else get_ai_provider()
        self._inventory = inventory or InventoryRepository()
        self._plans = plans or MealPlanRepository()
        self._preferences = preferences or PreferenceRepository()

    def create_ingredient_drafts(
        self, db: Session, user_id: UUID, payload: AiIngredientDraftRequest
    ) -> AiIngredientDraftListResponse:
        provider = self._require_provider()
        started = time.perf_counter()
        try:
            raw_drafts = provider.parse_ingredient_drafts(sanitize_text(payload.text))
            drafts = [IngredientDraft.model_validate(draft) for draft in raw_drafts]
        except PydanticValidationError as exc:
            raise AIOutputInvalidError("AI ingredient output did not match the schema") from exc

        validated = [self._validate_draft(draft) for draft in drafts]
        # 录入端与服务端同一套禁忌校验（R10）：命中过敏原/忌口 400，不建草稿。
        # 前端 constraintScan 仍是第二道防线（拦「花生酱」这类派生词）。
        preference = self._preferences.get_for_user(db, user_id)
        outcome = validate_drafts(
            validated,
            today=current_date(),
            allergens=list(preference.allergens or []) if preference else [],
            disliked=list(preference.disliked_ingredients or []) if preference else [],
        )
        validated = list(outcome.drafts)
        catalog = self._inventory.catalog_names_by_normalized(
            db, {draft.name.strip() for draft in validated}
        )
        response_drafts = [
            AiIngredientDraftResponse(
                name=draft.name.strip(),
                quantity=draft.quantity,
                unit=draft.unit.strip() if draft.unit else None,
                category=draft.category.strip() if draft.category else None,
                purchase_date=draft.purchase_date,
                expiry_date=draft.expiry_date,
                storage_location=draft.storage_location.value if draft.storage_location else None,
                uncertainties=list(draft.uncertainties),
                in_catalog=draft.name.strip().casefold() in catalog,
            )
            for draft in validated
        ]
        response = AiIngredientDraftListResponse(
            drafts=response_drafts,
            requires_confirmation=True,
            provider=provider.name,
            prompt_version=getattr(provider, "prompt_version", None),
            warnings=list(outcome.warnings),
        )
        # 录入端点不写业务数据，审计需要自己提交事务（提交边界仍在本服务方法内）
        self._record_audit(
            db,
            user_id=user_id,
            provider=provider,
            prompt_name="ingredient_draft",
            request=payload.model_dump(mode="json"),
            result=response,
            started=started,
            commit=True,
        )
        return response

    def create_meal_plan_draft(
        self,
        db: Session,
        user_id: UUID,
        payload: MealPlanDraftRequest,
        idempotency_key: str | None = None,
    ) -> MealPlanDraftResponse:
        constraints = payload.model_dump(mode="json")
        if idempotency_key is not None:
            constraints["_idempotency_key"] = idempotency_key
            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                {"key": f"meal-plan:{user_id}:{idempotency_key}"},
            )
            existing = self._plans.get_by_idempotency_key(db, user_id, idempotency_key)
            if existing is not None:
                response = self._replay_draft(existing)
                db.rollback()
                return response

        provider = self._require_provider()
        context = self._build_context(db, user_id, payload)
        started = time.perf_counter()
        try:
            ai_plan = AIMealPlan.model_validate(provider.generate_meal_plan(context))
        except PydanticValidationError as exc:
            raise AIOutputInvalidError("AI meal plan output did not match the schema") from exc

        self._validate_meal_plan(ai_plan)
        self._validate_allergens(ai_plan, context)

        # 把模型的告警/约束说明随草稿一起存下来（私有键，详情响应会剥离）。
        # 不存的话，**幂等重放**同一草稿时这两项就丢了（台账 BUG-014）：
        # 用户重试拿到的是同一份草稿，却看不到当初的风险提示。
        constraints["_ai_warnings"] = list(ai_plan.warnings)
        constraints["_ai_constraint_notes"] = list(ai_plan.constraint_notes)

        plan = MealPlanModel(
            user_id=user_id,
            plan_date=payload.plan_date,
            title=ai_plan.title.strip(),
            request_constraints=constraints,
            status="draft",
            ai_provider=provider.name,
        )
        inventory_by_key = {
            (item.display_name.strip().casefold(), item.unit.strip()): item
            for item in context.inventory
        }
        try:
            self._plans.add_plan(db, plan)
            db.flush()
            for sort_order, recipe in enumerate(ai_plan.recipes):
                item = MealPlanItem(
                    meal_plan_id=plan.id,
                    recipe_id=None,
                    recipe_snapshot=recipe.model_dump(mode="json"),
                    sort_order=sort_order,
                )
                self._plans.add_item(db, item)
                db.flush()
                for ingredient in recipe.ingredients:
                    self._plans.add_ingredient(
                        db,
                        self._build_ingredient(item.id, ingredient, inventory_by_key),
                    )
            # 审计与草稿在同一事务内提交：要么都留下，要么都不留
            self._record_audit(
                db,
                user_id=user_id,
                provider=provider,
                prompt_name="meal_plan",
                request=payload.model_dump(mode="json"),
                result=ai_plan,
                started=started,
                commit=False,
            )
            db.commit()
        except Exception:
            db.rollback()
            raise
        db.refresh(plan)
        return MealPlanDraftResponse(
            id=plan.id,
            plan_date=plan.plan_date,
            title=plan.title,
            status="draft",
            ai_provider=plan.ai_provider,
            warnings=list(ai_plan.warnings),
            constraint_notes=list(ai_plan.constraint_notes),
            requires_confirmation=True,
            expires_at=None,
        )

    def _require_provider(self) -> AIProvider:
        if self._provider is None:
            # 「本实例没配模型」与「配了但调用失败」要分开：
            # 前端据此给运营者一条能照着做的指引，而不是让终端用户对着
            # 「稍后重试」干等 —— 没配的话，重试一万次也没用。
            raise AINotConfiguredError("AI provider is not configured")
        return self._provider

    def _record_audit(
        self,
        db: Session,
        *,
        user_id: UUID,
        provider: AIProvider,
        prompt_name: str,
        request: object,
        result: object,
        started: float,
        commit: bool,
    ) -> None:
        """写一条 AI 调用审计（append-only）。

        审计是旁路能力：任何失败只记日志，不允许影响用户的正常请求。
        `commit=True` 用于本身不写业务数据的端点（录入草稿），
        `commit=False` 用于与业务数据同事务提交的场景（膳食计划草稿）。
        """
        try:
            record = InvocationRecord.build(
                user_id=user_id,
                provider=provider.name,
                model=getattr(provider, "model", "") or "unknown",
                prompt=prompt_meta(prompt_name),
                structured_mode=getattr(provider, "structured_mode", "json_object"),
                request=request,
                result=snapshot_of(result),
                usage=getattr(provider, "last_usage", None),
                latency_ms=round((time.perf_counter() - started) * 1000),
                attempts=getattr(provider, "attempts", 1),
            )
        except Exception:
            logger.warning("AI 审计记录组装失败（不影响主流程）", exc_info=True)
            return
        if not record_invocation_safely(db, record):
            return
        if commit:
            try:
                db.commit()
            except Exception:
                db.rollback()
                logger.warning("AI 审计提交失败（不影响主流程）", exc_info=True)

    def _build_context(
        self, db: Session, user_id: UUID, payload: MealPlanDraftRequest
    ) -> MealPlanContext:
        today = current_date()
        items = self._inventory.list_active_for_ai(db, user_id)
        inventory = [
            InventoryContextItem(
                id=item.id,
                display_name=item.display_name,
                quantity=item.quantity,
                unit=item.unit,
                expiry_date=item.expiry_date,
                status=inventory_status(item.expiry_date, today),
            )
            for item in items
        ]
        preference = self._preferences.get_for_user(db, user_id)
        preferences = (
            PreferenceContext(
                dietary_preferences=list(preference.dietary_preferences or []),
                allergens=list(preference.allergens or []),
                disliked_ingredients=list(preference.disliked_ingredients or []),
                default_servings=preference.default_servings,
                default_budget=preference.default_budget,
                default_cooking_minutes=preference.default_cooking_minutes,
            )
            if preference is not None
            else None
        )
        return MealPlanContext(
            plan_date=payload.plan_date,
            meals=payload.meals,
            servings=payload.servings,
            max_cooking_minutes=payload.max_cooking_minutes,
            use_expiring_first=payload.use_expiring_first,
            note=sanitize_text(payload.note) if payload.note else payload.note,
            inventory=inventory,
            preferences=preferences,
        )

    @staticmethod
    def _validate_draft(draft: IngredientDraft) -> IngredientDraft:
        name = draft.name.strip()
        if not name or len(name) > 80:
            raise AIOutputInvalidError("AI ingredient name is invalid")
        AIService._validate_quantity(draft.quantity, "ingredient quantity")
        if draft.unit is not None and len(draft.unit.strip()) > 32:
            raise AIOutputInvalidError("AI ingredient unit is too long")
        if draft.category is not None and len(draft.category.strip()) > 100:
            raise AIOutputInvalidError("AI ingredient category is too long")
        if (
            draft.purchase_date is not None
            and draft.expiry_date is not None
            and draft.expiry_date < draft.purchase_date
        ):
            raise AIOutputInvalidError("AI ingredient expiry date is before purchase date")
        return draft

    @staticmethod
    def _replay_draft(plan: MealPlanModel) -> MealPlanDraftResponse:
        """重放同一份草稿（同 Idempotency-Key 重复提交时）。

        必须与首次返回**逐字节一致**（ADR-0002 对 confirm 的同一条要求）：
        模型当初给的告警与约束说明要一并回放，否则用户重试后拿到的草稿
        **少了风险提示**（台账 BUG-014）。
        """
        if plan.status != "draft":
            raise StateConflictError("Meal plan was already confirmed")
        stored = dict(plan.request_constraints or {})
        return MealPlanDraftResponse(
            id=plan.id,
            plan_date=plan.plan_date,
            title=plan.title,
            status="draft",
            ai_provider=plan.ai_provider,
            warnings=_string_list(stored.get("_ai_warnings")),
            constraint_notes=_string_list(stored.get("_ai_constraint_notes")),
            requires_confirmation=True,
            expires_at=None,
        )

    @staticmethod
    def _validate_allergens(plan: AIMealPlan, context: MealPlanContext) -> None:
        preferences = context.preferences
        conflicts = validate_meal_plan_allergens(
            [
                (recipe.name, [ingredient.name for ingredient in recipe.ingredients])
                for recipe in plan.recipes
            ],
            allergens=preferences.allergens if preferences else [],
            disliked=preferences.disliked_ingredients if preferences else [],
        )
        if conflicts:
            raise ValidationError(
                "命中过敏原或忌口，本次不生成膳食计划",
                details={
                    "conflicts": [
                        {"allergen": item.allergen, "source": item.source} for item in conflicts
                    ]
                },
            )

    @staticmethod
    def _validate_meal_plan(plan: AIMealPlan) -> None:
        title = plan.title.strip()
        if not title or len(title) > 200:
            raise AIOutputInvalidError("AI meal plan title is invalid")
        if not plan.recipes:
            raise AIOutputInvalidError("AI meal plan must contain at least one recipe")
        if len(plan.recipes) > 20:
            raise AIOutputInvalidError("AI meal plan contains too many recipes")
        for recipe in plan.recipes:
            name = recipe.name.strip()
            if not name or len(name) > 200:
                raise AIOutputInvalidError("AI recipe name is invalid")
            if not recipe.ingredients:
                raise AIOutputInvalidError("AI recipe must contain at least one ingredient")
            if len(recipe.ingredients) > 100:
                raise AIOutputInvalidError("AI recipe contains too many ingredients")
            if len(recipe.steps) > 100:
                raise AIOutputInvalidError("AI recipe contains too many steps")
            for ingredient in recipe.ingredients:
                ingredient_name = ingredient.name.strip()
                if not ingredient_name or len(ingredient_name) > 200:
                    raise AIOutputInvalidError("AI recipe ingredient name is invalid")
                AIService._validate_quantity(ingredient.quantity, "recipe ingredient quantity")
                if ingredient.unit is not None and len(ingredient.unit.strip()) > 32:
                    raise AIOutputInvalidError("AI recipe ingredient unit is too long")

    @staticmethod
    def _validate_quantity(value: Decimal | None, label: str) -> None:
        if value is None:
            return
        if value <= 0:
            raise AIOutputInvalidError(f"AI {label} must be positive")
        if len(value.as_tuple().digits) > 12:
            raise AIOutputInvalidError(f"AI {label} is too large")
        if value != value.quantize(QUANTUM):
            raise AIOutputInvalidError(f"AI {label} must have at most 3 decimal places")

    @staticmethod
    def _build_ingredient(
        item_id: UUID,
        ingredient: RecipeIngredient,
        inventory_by_key: dict[tuple[str, str], InventoryContextItem],
    ) -> MealPlanIngredient:
        name = ingredient.name.strip()
        unit = (ingredient.unit or "").strip()
        matched = inventory_by_key.get((name.casefold(), unit)) if unit else None
        if matched is None and not unit:
            candidates = [
                item
                for (item_name, _), item in inventory_by_key.items()
                if item_name == name.casefold()
            ]
            matched = candidates[0] if candidates else None
        if matched is not None and not unit:
            unit = matched.unit
        required = ingredient.quantity if ingredient.quantity is not None else Decimal("0")
        is_missing = matched is None or ingredient.quantity is None or required > matched.quantity
        return MealPlanIngredient(
            meal_plan_item_id=item_id,
            inventory_item_id=matched.id if matched is not None else None,
            display_name=name,
            required_quantity=required,
            actual_quantity=None,
            unit=unit,
            is_missing=is_missing,
        )
