"""AI draft endpoints.

These endpoints only generate drafts. They never write inventory or deduct stock; a separate
user confirmation calls ``/meal-plans/{id}/confirm``.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, status
from sqlalchemy.orm import Session

from app.api.dependencies import CurrentUser
from app.core.errors import ValidationError
from app.db.session import get_db
from app.schemas.ai import (
    AiIngredientDraftListResponse,
    AiIngredientDraftRequest,
    MealPlanDraftRequest,
    MealPlanDraftResponse,
)
from app.services.ai_service import AIService

router = APIRouter(prefix="/ai", tags=["ai"])


@router.post(
    "/ingredient-drafts",
    response_model=AiIngredientDraftListResponse,
    summary="Generate ingredient drafts without writing inventory",
)
def create_ingredient_drafts(
    payload: AiIngredientDraftRequest,
    current_user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
) -> AiIngredientDraftListResponse:
    return AIService().create_ingredient_drafts(db, current_user.id, payload)


@router.post(
    "/meal-plans",
    response_model=MealPlanDraftResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Generate and persist a draft meal plan without deducting inventory",
)
def create_meal_plan_draft(
    payload: MealPlanDraftRequest,
    current_user: CurrentUser,
    db: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> MealPlanDraftResponse:
    normalized_key: str | None = None
    if idempotency_key is not None:
        try:
            normalized_key = str(UUID(idempotency_key.strip()))
        except ValueError:
            raise ValidationError("Idempotency-Key must be a valid UUID") from None
    return AIService().create_meal_plan_draft(
        db, current_user.id, payload, idempotency_key=normalized_key
    )
