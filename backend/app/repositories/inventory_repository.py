"""User-scoped persistence queries for inventory items and transactions."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.domain.expiry import EXPIRING_WINDOW_DAYS
from app.models.ingredient import IngredientCatalog
from app.models.inventory import InventoryItem, InventoryTransaction


def _escape_like(value: str) -> str:
    """Make user input match literally in a LIKE/ILIKE pattern."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class InventoryRepository:
    """Every query is filtered by user_id so callers cannot cross user boundaries."""

    def get(
        self,
        db: Session,
        user_id: UUID,
        item_id: UUID,
        *,
        include_archived: bool = False,
    ) -> InventoryItem | None:
        statement = select(InventoryItem).where(
            InventoryItem.id == item_id,
            InventoryItem.user_id == user_id,
        )
        if not include_archived:
            statement = statement.where(InventoryItem.archived_at.is_(None))
        return db.scalar(statement)

    def ingredient_exists(self, db: Session, ingredient_id: UUID) -> bool:
        return (
            db.scalar(select(IngredientCatalog.id).where(IngredientCatalog.id == ingredient_id))
            is not None
        )

    def list_categories(self, db: Session) -> list[str]:
        """Distinct catalog categories for the filter dropdown (catalog is shared)."""
        statement = (
            select(IngredientCatalog.category)
            .where(IngredientCatalog.category.is_not(None))
            .distinct()
            .order_by(IngredientCatalog.category)
        )
        return list(db.scalars(statement))

    def list_items(
        self,
        db: Session,
        user_id: UUID,
        *,
        today: date,
        page: int,
        page_size: int,
        name: str | None = None,
        category: str | None = None,
        status: str | None = None,
        include_archived: bool = False,
    ) -> tuple[list[InventoryItem], int]:
        conditions = [InventoryItem.user_id == user_id]
        if not include_archived:
            conditions.append(InventoryItem.archived_at.is_(None))
        if name:
            conditions.append(
                InventoryItem.display_name.ilike(f"%{_escape_like(name)}%", escape="\\")
            )
        if category:
            conditions.append(IngredientCatalog.category == category)
        conditions.extend(self.status_conditions(status, today))

        statement = select(InventoryItem)
        count_statement = select(func.count()).select_from(InventoryItem)
        if category:
            statement = statement.join(
                IngredientCatalog, InventoryItem.ingredient_id == IngredientCatalog.id
            )
            count_statement = count_statement.join(
                IngredientCatalog, InventoryItem.ingredient_id == IngredientCatalog.id
            )

        statement = statement.where(*conditions)
        count_statement = count_statement.where(*conditions)
        ordered = (
            statement.order_by(
                InventoryItem.expiry_date.asc().nulls_last(),
                InventoryItem.created_at.desc(),
                InventoryItem.id.asc(),
            )
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        items = list(db.scalars(ordered))
        total = db.scalar(count_statement) or 0
        return items, total

    def list_expiring(
        self,
        db: Session,
        user_id: UUID,
        *,
        today: date,
        window_days: int,
    ) -> list[InventoryItem]:
        statement = (
            select(InventoryItem)
            .where(
                InventoryItem.user_id == user_id,
                InventoryItem.archived_at.is_(None),
                InventoryItem.quantity > Decimal("0"),
                InventoryItem.expiry_date.is_not(None),
                InventoryItem.expiry_date <= today + timedelta(days=window_days),
            )
            .order_by(InventoryItem.expiry_date.asc(), InventoryItem.id.asc())
        )
        return list(db.scalars(statement))

    def lock_items_for_update(
        self, db: Session, user_id: UUID, item_ids: list[UUID]
    ) -> list[InventoryItem]:
        """Lock inventory rows in a deterministic order to avoid deadlocks."""
        statement = (
            select(InventoryItem)
            .where(
                InventoryItem.user_id == user_id,
                InventoryItem.id.in_(item_ids),
            )
            .order_by(InventoryItem.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return list(db.scalars(statement))

    def add(self, db: Session, item: InventoryItem) -> None:
        db.add(item)

    def add_transaction(self, db: Session, transaction: InventoryTransaction) -> None:
        db.add(transaction)

    def update_fields(
        self,
        db: Session,
        *,
        user_id: UUID,
        item_id: UUID,
        expected_version: int,
        values: dict[str, Any],
    ) -> int:
        """Optimistic update guarded by version; returns affected rows."""
        statement = (
            update(InventoryItem)
            .where(
                InventoryItem.id == item_id,
                InventoryItem.user_id == user_id,
                InventoryItem.version == expected_version,
            )
            .values(**values, version=expected_version + 1)
        )
        result = db.execute(statement.execution_options(synchronize_session=False))
        return int(result.rowcount or 0)

    def list_active_for_ai(self, db: Session, user_id: UUID) -> list[InventoryItem]:
        """Return all non-archived, positive-quantity batches for AI context."""
        statement = (
            select(InventoryItem)
            .where(
                InventoryItem.user_id == user_id,
                InventoryItem.archived_at.is_(None),
                InventoryItem.quantity > Decimal("0"),
            )
            .order_by(
                InventoryItem.expiry_date.asc().nulls_last(),
                InventoryItem.id.asc(),
            )
        )
        return list(db.scalars(statement))

    def catalog_id_by_normalized_name(self, db: Session, name: str) -> UUID | None:
        """Return the catalog id whose canonical name matches the input exactly."""
        normalized = name.strip().casefold()
        if not normalized:
            return None
        statement = (
            select(IngredientCatalog.id)
            .where(func.lower(func.btrim(IngredientCatalog.canonical_name)) == normalized)
            .limit(1)
        )
        return db.scalar(statement)

    def catalog_names_by_normalized(self, db: Session, names: set[str]) -> set[str]:
        """Return normalized catalog names found for the supplied names."""
        normalized = {name.strip().casefold() for name in names if name.strip()}
        if not normalized:
            return set()
        statement = select(IngredientCatalog.canonical_name).where(
            func.lower(func.btrim(IngredientCatalog.canonical_name)).in_(normalized)
        )
        return {name.casefold() for name in db.scalars(statement)}

    def list_transactions(
        self, db: Session, user_id: UUID, item_id: UUID
    ) -> list[InventoryTransaction]:
        statement = (
            select(InventoryTransaction)
            .where(
                InventoryTransaction.user_id == user_id,
                InventoryTransaction.inventory_item_id == item_id,
            )
            .order_by(InventoryTransaction.created_at.asc())
        )
        return list(db.scalars(statement))

    @staticmethod
    def status_conditions(status: str | None, today: date) -> list[Any]:
        """Return the shared SQL predicates for derived inventory expiry status."""
        if status == "expired":
            return [InventoryItem.expiry_date.is_not(None), InventoryItem.expiry_date < today]
        if status == "expiring":
            return [
                InventoryItem.expiry_date.is_not(None),
                InventoryItem.expiry_date >= today,
                InventoryItem.expiry_date <= today + timedelta(days=EXPIRING_WINDOW_DAYS),
            ]
        if status == "normal":
            return [
                or_(
                    InventoryItem.expiry_date.is_(None),
                    InventoryItem.expiry_date > today + timedelta(days=EXPIRING_WINDOW_DAYS),
                )
            ]
        return []
