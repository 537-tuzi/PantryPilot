"""Prompt Registry 测试（C 组，S2-2）：版本锁定、占位符、校验和。"""

from __future__ import annotations

import pytest

from app.ai.prompt_registry import (
    PromptNotFoundError,
    checksum,
    locked_version,
    render,
)


def test_locked_versions_are_v1() -> None:
    assert locked_version("ingredient_draft") == "v1"
    assert locked_version("meal_plan") == "v1"


def test_unknown_prompt_raises() -> None:
    with pytest.raises(PromptNotFoundError):
        locked_version("not_exist")


def test_checksum_is_stable_and_short() -> None:
    a = checksum("hello prompt")
    assert a == checksum("hello prompt")
    assert len(a) == 16
    assert a != checksum("hello prompt v2")


def test_render_returns_version_and_checksum() -> None:
    result = render("ingredient_draft")
    assert result.name == "ingredient_draft"
    assert result.version == "v1"
    assert len(result.checksum) == 16
    assert "JSON" in result.system


def test_render_meal_plan() -> None:
    result = render("meal_plan")
    assert result.version == "v1"
    assert "用时" in result.system or "铁律" in result.system
