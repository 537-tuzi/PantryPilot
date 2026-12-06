"""指标算法自测（C 组，S2-7）：用构造数据验证字段比对与臆造判定。"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from tests.ai.metrics import field_accuracy, hallucination_count, normalize


def test_normalize_decimal_to_three_places() -> None:
    assert normalize(Decimal("2")) == Decimal("2.000")
    assert normalize("2") == "2"


def test_normalize_date_to_iso() -> None:
    assert normalize(date(2026, 12, 3)) == "2026-12-03"


def test_field_accuracy_all_hit() -> None:
    actual = {"drafts": [{"name": "鸡蛋", "quantity": "2.000", "expiry_date": "2026-11-20"}]}
    expected = {
        "drafts[0].name": "鸡蛋",
        "drafts[0].quantity": "2",
        "drafts[0].expiry_date": "2026-11-20",
    }
    assert field_accuracy(actual, expected) == (3, 3)


def test_null_expectation_counts_as_hit_when_empty() -> None:
    actual = {"drafts": [{"name": "青菜", "quantity": None}]}
    expected = {"drafts[0].name": "青菜", "drafts[0].quantity": None}
    assert field_accuracy(actual, expected) == (2, 2)


def test_hallucination_detected() -> None:
    actual = {"drafts": [{"name": "青菜", "quantity": "5"}]}
    expected = {"drafts[0].name": "青菜", "drafts[0].quantity": None}
    assert hallucination_count(actual, expected) == 1


def test_missing_path_is_not_hallucination() -> None:
    actual = {"drafts": [{"name": "青菜"}]}
    expected = {"drafts[0].name": "青菜", "drafts[0].expiry_date": None}
    assert hallucination_count(actual, expected) == 0
