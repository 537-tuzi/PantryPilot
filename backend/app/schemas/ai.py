"""Schemas for AI drafts. They mirror the frozen frontend contract and never touch inventory."""

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_serializer, field_validator

QUANTUM = Decimal("0.001")


class AiIngredientDraftRequest(BaseModel):
    """Natural-language input for ingredient draft extraction."""

    text: str = Field(min_length=1, max_length=2000)

    @field_validator("text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("text must not be blank")
        return normalized


class AiIngredientDraftResponse(BaseModel):
    """One suggested ingredient line; the client must confirm it before saving."""

    name: str = Field(min_length=1, max_length=80)
    quantity: Decimal | None = Field(default=None, gt=0, max_digits=12, decimal_places=3)
    unit: str | None = Field(default=None, max_length=32)
    category: str | None = Field(default=None, max_length=100)
    purchase_date: date | None = None
    expiry_date: date | None = None
    storage_location: str | None = Field(default=None, max_length=100)
    uncertainties: list[str] = Field(default_factory=list)
    in_catalog: bool = False

    @field_serializer("quantity")
    def serialize_quantity(self, value: Decimal | None) -> str | None:
        if value is None:
            return None
        return format(value.quantize(QUANTUM), "f")


class AiIngredientDraftListResponse(BaseModel):
    """Draft list; requires_confirmation makes the no-write contract explicit."""

    drafts: list[AiIngredientDraftResponse] = Field(default_factory=list)
    requires_confirmation: bool = True
    provider: str
    prompt_version: str | None = None
    warnings: list[str] = Field(default_factory=list)


class MealPlanDraftRequest(BaseModel):
    """Constraints accepted by the AI meal-plan generator."""

    plan_date: date
    meals: int = Field(ge=1, le=7)
    servings: int = Field(ge=1, le=12)
    max_cooking_minutes: int | None = Field(default=None, ge=1, le=600)
    use_expiring_first: bool = True
    note: str | None = Field(default=None, max_length=500)

    @field_validator("note")
    @classmethod
    def strip_note(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class MealPlanDraftResponse(BaseModel):
    """A persisted draft plan; the client navigates to its detail page using id."""

    id: UUID
    plan_date: date
    title: str
    status: Literal["draft"]
    ai_provider: str
    warnings: list[str] = Field(default_factory=list)
    constraint_notes: list[str] = Field(default_factory=list)
    requires_confirmation: bool = True
    expires_at: datetime | None = None
