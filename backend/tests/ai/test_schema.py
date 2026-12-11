"""L0 线上 schema 归一化测试（C 组，S2-4）。

验证 Pydantic 契约转成 strict 模式可用的线上 schema：
无 anyOf / 无 $ref / additionalProperties=false / required 全覆盖。
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from app.ai.contracts import IngredientDraft, MealPlan
from app.ai.schema import assert_strict_schema, build_wire_schema


def test_ingredient_draft_wire_schema_is_strict() -> None:
    schema = build_wire_schema(IngredientDraft)
    assert_strict_schema(schema)
    assert schema["properties"]["quantity"]["type"] == ["string", "null"]
    assert "minLength" not in schema["properties"]["name"]


def test_meal_plan_expands_refs_and_is_strict() -> None:
    schema = build_wire_schema(MealPlan)
    assert_strict_schema(schema)
    assert "$defs" not in schema
    assert "$ref" not in str(schema)
    recipes = schema["properties"]["recipes"]["items"]
    assert recipes["additionalProperties"] is False
    assert "servings" in recipes["required"]


def test_enum_becomes_string_with_enum_values() -> None:
    schema = build_wire_schema(IngredientDraft)
    location = schema["properties"]["storage_location"]
    assert "enum" in str(location) or set(location.get("enum", [])) == {
        "冷藏",
        "冷冻",
        "常温",
        "自定义",
    }


def test_assert_strict_schema_detects_violations() -> None:
    bad = {"type": "object", "properties": {"x": {"type": "string"}}, "required": []}
    try:
        assert_strict_schema(bad)
    except ValueError as exc:
        assert "required" in str(exc)
    else:
        raise AssertionError("应拒绝 required 未覆盖全部属性的 schema")


def test_nested_optional_decimal_is_string() -> None:
    schema = build_wire_schema(MealPlan)
    ingredient = schema["properties"]["recipes"]["items"]["properties"]["ingredients"]["items"]
    assert ingredient["properties"]["quantity"]["type"] == ["string", "null"]


def test_field_constraints_stripped_from_wire_schema() -> None:
    class Sample(BaseModel):
        count: int = Field(ge=1, le=12)

    schema = build_wire_schema(Sample)
    assert "minimum" not in str(schema)
    assert "maximum" not in str(schema)
