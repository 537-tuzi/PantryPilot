"""L1 测试：AI 调用审计写入（append-only，零数据库）。"""

from __future__ import annotations

import json
from uuid import uuid4

import pytest

from app.ai.audit import (
    InvocationRecord,
    params_of,
    prompt_meta,
    record_invocation,
    record_invocation_safely,
    request_hash,
    snapshot_of,
)
from app.ai.usage import TokenUsage


class FakeSession:
    """记录 execute 调用，不连数据库。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, object] | None]] = []
        self.committed = 0

    def execute(self, statement, params=None):  # type: ignore[no-untyped-def]
        self.calls.append((str(statement), params))
        return None

    def commit(self) -> None:
        self.committed += 1


class BrokenSession:
    def execute(self, statement, params=None):  # type: ignore[no-untyped-def]
        raise RuntimeError("db down")


def _record(**overrides):  # type: ignore[no-untyped-def]
    base = dict(
        user_id=uuid4(),
        provider="openai-compatible",
        model="glm-4-flash-250414",
        prompt=prompt_meta("meal_plan"),
        structured_mode="json_object",
        request={"plan_date": "2026-12-12", "note": "少油"},
        result={"title": "两菜一汤", "recipes": []},
        latency_ms=1234,
        attempts=2,
    )
    base.update(overrides)
    return InvocationRecord.build(**base)


def test_prompt_meta_matches_locked_version() -> None:
    meta = prompt_meta("ingredient_draft")
    assert meta.name == "ingredient_draft"
    assert meta.version == "v1"
    assert len(meta.checksum) == 16
    assert meta.checksum == prompt_meta("ingredient_draft").checksum


def test_request_hash_is_stable_and_order_insensitive() -> None:
    left = request_hash({"a": 1, "b": [2, 3]})
    right = request_hash({"b": [2, 3], "a": 1})
    assert left == right
    assert left != request_hash({"a": 1, "b": [2, 4]})
    assert len(left) == 32


def test_record_carries_audit_fields_without_raw_text() -> None:
    rec = _record(request={"plan_date": "2026-12-12", "note": "用户原话不该落库"})
    params = params_of(rec)
    assert params["prompt_name"] == "meal_plan"
    assert params["prompt_version"] == "v1"
    assert params["structured_mode"] == "json_object"
    assert params["latency_ms"] == 1234
    assert params["attempts"] == 2
    # 只有请求指纹，没有用户原话
    assert "用户原话不该落库" not in json.dumps(params, ensure_ascii=False)
    assert len(str(params["request_hash"])) == 32


def test_unknown_structured_mode_falls_back_to_json_object() -> None:
    rec = _record(structured_mode="whatever")
    assert rec.structured_mode == "json_object"


def test_missing_usage_is_recorded_as_absent_not_zero() -> None:
    rec = _record(usage=None)
    assert rec.usage_present is False
    assert rec.input_tokens == 0
    assert rec.output_tokens == 0


def test_present_usage_is_recorded() -> None:
    rec = _record(usage=TokenUsage(input_tokens=12, output_tokens=34))
    assert rec.usage_present is True
    assert rec.input_tokens == 12
    assert rec.output_tokens == 34


def test_record_invocation_issues_single_insert() -> None:
    session = FakeSession()
    record_invocation(session, _record())
    assert len(session.calls) == 1
    sql, params = session.calls[0]
    assert sql.strip().upper().startswith("INSERT INTO AI_INVOCATIONS")
    assert "UPDATE" not in sql.upper() and "DELETE" not in sql.upper()
    assert params is not None and params["model"] == "glm-4-flash-250414"
    # 不自行提交：事务边界留在服务层
    assert session.committed == 0


def test_record_invocation_safely_swallows_errors() -> None:
    assert record_invocation_safely(BrokenSession(), _record()) is False


def test_record_invocation_safely_reports_success() -> None:
    assert record_invocation_safely(FakeSession(), _record()) is True


def test_snapshot_of_converts_pydantic_and_nested() -> None:
    from app.ai.contracts import IngredientDraft

    draft = IngredientDraft(name="鸡蛋", quantity="2", unit="个")
    snap = snapshot_of([draft])
    assert isinstance(snap, list)
    assert snap[0]["name"] == "鸡蛋"
    assert snap[0]["quantity"] == "2"


@pytest.mark.parametrize("latency,attempts", [(-5, 0), (0, -1)])
def test_latency_and_attempts_are_clamped(latency: int, attempts: int) -> None:
    rec = _record(latency_ms=latency, attempts=attempts)
    assert rec.latency_ms >= 0
    assert rec.attempts >= 1
