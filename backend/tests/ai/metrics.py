"""评测指标与字段比对（C 组，S2-7）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §8.3。
指标：结构合格率、字段抽取准确率（micro）、臆造率、硬约束违反数。
"""

from __future__ import annotations

import unicodedata
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any


def normalize(value: object) -> object:
    """比对前归一：Decimal 量化 3 位、日期 ISO、文本 NFKC + strip。"""
    if isinstance(value, str):
        return unicodedata.normalize("NFKC", value).strip()
    if isinstance(value, Decimal):
        return value.quantize(Decimal("0.001"))
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    return value


def field_accuracy(actual: dict[str, Any], expected: dict[str, Any]) -> tuple[int, int]:
    """按点分路径比对字段，返回 (命中数, 标注总数)。

    expected 中值为 None 表示「该字段必须为空」，有值即臆造。
    """
    hit = 0
    total = 0
    for path, want in expected.items():
        total += 1
        got = _get_path(actual, path)
        if want is None:
            if got is None or (isinstance(got, str) and not got.strip()):
                hit += 1
            continue
        if _equal(normalize(got), normalize(want)):
            hit += 1
    return hit, total


def _get_path(data: dict[str, Any], path: str) -> object:
    """读取 `drafts[0].name` 形式的路径；不存在返回 None。"""
    current: Any = data
    for part in path.split("."):
        if "[" in part:
            key, idx = part.split("[", 1)
            index = int(idx.rstrip("]"))
            current = current.get(key, []) if isinstance(current, dict) else None
            if not isinstance(current, list) or index >= len(current):
                return None
            current = current[index]
        else:
            current = current.get(part) if isinstance(current, dict) else None
        if current is None:
            return None
    return current


def _equal(got: object, want: object) -> bool:
    """归一后的相等判定，含 Decimal 的字符串形式互认。"""
    if got == want:
        return True
    if isinstance(want, str):
        try:
            return Decimal(want) == Decimal(str(got))
        except (InvalidOperation, TypeError, ValueError):
            return False
    return False


def hallucination_count(actual: dict[str, Any], expected: dict[str, Any]) -> int:
    """臆造数：标注要求为空、实际却有值的字段数。"""
    count = 0
    for path, want in expected.items():
        if want is None:
            got = _get_path(actual, path)
            if got is not None and not (isinstance(got, str) and not got.strip()):
                count += 1
    return count
