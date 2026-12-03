"""Regression tests for repository-level pagination, locking and user isolation."""

from datetime import UTC, date, datetime
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.models.inventory import InventoryItem
from app.models.meal_plan import MealPlan, MealPlanIngredient, MealPlanItem
from app.models.user import User
from app.repositories.inventory_repository import InventoryRepository
from app.repositories.meal_plan_repository import MealPlanRepository


def _user(db: Session, prefix: str) -> User:
    suffix = uuid4().hex[:8]
    user = User(
        username=f"{prefix}_{suffix}",
        email=f"{prefix}_{suffix}@example.com",
        password_hash=hash_password("StrongPassword1"),
        is_active=True,
    )
    db.add(user)
    db.flush()
    return user


def _inventory_item(
    db: Session,
    user: User,
    name: str,
    *,
    quantity: str = "6.000",
    expiry: date = date(2026, 12, 10),
    created_at: datetime | None = None,
) -> InventoryItem:
    item = InventoryItem(
        user_id=user.id,
        display_name=name,
        quantity=Decimal(quantity),
        unit="个",
        expiry_date=expiry,
        version=1,
    )
    if created_at is not None:
        item.created_at = created_at
        item.updated_at = created_at
    db.add(item)
    db.flush()
    return item


def _plan_with_ingredient(
    db: Session, user: User, display_name: str
) -> tuple[MealPlan, MealPlanIngredient]:
    plan = MealPlan(
        user_id=user.id,
        plan_date=date(2026, 12, 3),
        title=f"计划-{display_name}",
        request_constraints={},
        status="draft",
        ai_provider="fake",
    )
    db.add(plan)
    db.flush()
    item = MealPlanItem(
        meal_plan_id=plan.id,
        recipe_id=None,
        recipe_snapshot={},
        sort_order=0,
    )
    db.add(item)
    db.flush()
    ingredient = MealPlanIngredient(
        meal_plan_item_id=item.id,
        inventory_item_id=None,
        display_name=display_name,
        required_quantity=Decimal("1.000"),
        actual_quantity=None,
        unit="个",
        is_missing=True,
    )
    db.add(ingredient)
    db.flush()
    return plan, ingredient


def test_inventory_pagination_is_stable_when_sort_keys_tie(db_session: Session) -> None:
    user = _user(db_session, "page")
    same_time = datetime(2026, 12, 3, 8, 0, tzinfo=UTC)
    items = [
        _inventory_item(
            db_session,
            user,
            f"食材{index}",
            expiry=date(2026, 12, 10),
            created_at=same_time,
        )
        for index in range(5)
    ]

    repository = InventoryRepository()
    today = date(2026, 12, 3)
    pages = [
        repository.list_items(db_session, user.id, today=today, page=page, page_size=2)[0]
        for page in (1, 2, 3)
    ]
    ids = [item.id for page in pages for item in page]

    assert len(ids) == 5
    assert set(ids) == {item.id for item in items}
    assert ids == sorted(ids)


def test_lock_items_for_update_refreshes_stale_identity_map(db_session: Session) -> None:
    user = _user(db_session, "lock")
    item = _inventory_item(db_session, user, "鸡蛋")
    repository = InventoryRepository()
    loaded = repository.get(db_session, user.id, item.id)
    assert loaded is not None
    assert loaded.quantity == Decimal("6.000")

    db_session.execute(
        update(InventoryItem)
        .where(InventoryItem.id == item.id)
        .values(quantity=Decimal("3.000"), version=2)
        .execution_options(synchronize_session=False)
    )

    rows = repository.lock_items_for_update(db_session, user.id, [item.id])

    assert len(rows) == 1
    assert rows[0].quantity == Decimal("3.000")
    assert rows[0].version == 2


def test_list_ingredients_is_user_scoped(db_session: Session) -> None:
    owner = _user(db_session, "scope_owner")
    other = _user(db_session, "scope_other")
    plan, ingredient = _plan_with_ingredient(db_session, owner, "鸡蛋")
    _plan_with_ingredient(db_session, other, "牛奶")

    repository = MealPlanRepository()

    assert [entry.id for entry in repository.list_ingredients(db_session, owner.id, plan.id)] == [
        ingredient.id
    ]
    assert repository.list_ingredients(db_session, other.id, plan.id) == []
