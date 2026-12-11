"""线上 JSON Schema 归一化（C 组，S2-4）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §3.8。
Pydantic 的 model_json_schema() 直接用会踩 OpenAI strict 的四条硬性要求
（anyOf 多分支 / 缺 additionalProperties: false / 可选字段不在 required / 带 default+title）。
本模块把 Pydantic 契约翻译成厂商可用的"线上 schema"：形状由它保证，
取值范围仍由 Pydantic 契约在本地校验（分工见设计文档）。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel

_STRIPPED_KEYWORDS = frozenset(
    {
        "title",
        "default",
        "examples",
        "$defs",
        "minimum",
        "maximum",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "multipleOf",
        "minLength",
        "maxLength",
        "pattern",
        "minItems",
        "maxItems",
        "uniqueItems",
    }
)

# anyOf 多分支时的类型优先级：Decimal 会给出 number 与 string，取 string。
_TYPE_PREFERENCE = ("string", "integer", "number", "boolean")


def build_wire_schema(model: type[BaseModel]) -> dict[str, Any]:
    """由 Pydantic 模型生成 strict 模式可用的线上 JSON Schema。"""
    raw = model.model_json_schema()
    defs = raw.get("$defs", {})
    root = _normalize_object(raw, defs, frozenset())
    root.pop("$defs", None)
    return root


def _inline_ref(node: dict[str, Any], defs: dict[str, Any], seen: frozenset[str]) -> dict[str, Any]:
    """把 $ref 指向的定义就地展开；递归模型直接报错。"""
    ref = node.get("$ref")
    if ref is None:
        return node
    name = ref.rsplit("/", 1)[-1]
    if name in seen:
        raise ValueError(f"不支持递归模型：{name}")
    target = defs.get(name)
    if target is None:
        raise ValueError(f"schema 引用了未定义的类型：{name}")
    return _inline_ref(target, defs, seen | {name})


def _type_rank(node: dict[str, Any]) -> int:
    """类型优先级，数字越小越优先。"""
    kind = node.get("type")
    if isinstance(kind, str) and kind in _TYPE_PREFERENCE:
        return _TYPE_PREFERENCE.index(kind)
    return len(_TYPE_PREFERENCE)


def _merge_variants(
    variants: list[dict[str, Any]],
    defs: dict[str, Any],
    seen: frozenset[str],
) -> dict[str, Any]:
    """把 anyOf 的多个分支合并成 strict 模式接受的单个节点。"""
    nullable = False
    candidates: list[dict[str, Any]] = []
    for variant in variants:
        normalized = _normalize(variant, defs, seen)
        if normalized.get("type") == "null":
            nullable = True
            continue
        candidates.append(normalized)
    if not candidates:
        return {"type": "null"}
    chosen = dict(candidates[0])
    if len(candidates) > 1:
        chosen = min(candidates, key=_type_rank)
    if not nullable:
        return chosen
    kind = chosen.get("type")
    if isinstance(kind, str):
        chosen["type"] = [kind, "null"]
    elif isinstance(kind, list):
        chosen["type"] = [*kind, "null"]
    else:
        chosen["anyOf"] = [chosen, {"type": "null"}]
    return chosen


def _normalize(node: dict[str, Any], defs: dict[str, Any], seen: frozenset[str]) -> dict[str, Any]:
    """归一化任意一个 schema 节点。"""
    node = _inline_ref(node, defs, seen)
    if "anyOf" in node:
        return _merge_variants(list(node["anyOf"]), defs, seen)
    if node.get("type") == "object" or "properties" in node:
        return _normalize_object(node, defs, seen)
    result: dict[str, Any] = {}
    for key, value in node.items():
        if key in _STRIPPED_KEYWORDS:
            continue
        if key == "items":
            result[key] = _normalize(value, defs, seen)
            continue
        result[key] = value
    return result


def _normalize_object(
    node: dict[str, Any], defs: dict[str, Any], seen: frozenset[str]
) -> dict[str, Any]:
    """归一化 object 节点：补 additionalProperties、把所有属性放进 required。"""
    properties = node.get("properties") or {}
    normalized_properties: dict[str, Any] = {}
    for name, child in properties.items():
        normalized_properties[name] = _normalize(child, defs, seen)
    result: dict[str, Any] = {
        "type": "object",
        "properties": normalized_properties,
        "required": sorted(normalized_properties),
        "additionalProperties": False,
    }
    if "description" in node:
        result["description"] = node["description"]
    return result


def assert_strict_schema(schema: dict[str, Any]) -> None:
    """自检：strict 模式的四条硬性要求。供测试与能力探测使用。"""
    violations: list[str] = []

    def walk(node: Any, path: str) -> None:
        if not isinstance(node, dict):
            return
        if "anyOf" in node:
            violations.append(f"{path}: anyOf")
        if "$ref" in node:
            violations.append(f"{path}: $ref")
        if node.get("type") == "object":
            if node.get("additionalProperties") is not False:
                violations.append(f"{path}: additionalProperties != false")
            props = node.get("properties", {})
            required = set(node.get("required", []))
            if set(props) != required:
                violations.append(f"{path}: required 未覆盖全部属性")
        for key, value in node.items():
            if isinstance(value, dict):
                walk(value, f"{path}.{key}")
            elif isinstance(value, list):
                for i, item in enumerate(value):
                    walk(item, f"{path}.{key}[{i}]")

    walk(schema, "$")
    if violations:
        raise ValueError("线上 schema 不满足 strict 要求:\n" + "\n".join(violations))
