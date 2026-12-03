"""架构守护测试（C 组，S2-11）：用 AST 静态分析锁定分层纪律。

依据 docs/research/2026-11-21-AI层落地设计调研.md §9.5 三条红线：
1. AI 层不得 import db / models / repositories / services / api；
2. AI 层只能依赖 contracts / provider 与 core（配置、错误）；
3. 只有 ai 端点与 ai_service 依赖 app.ai，其余业务端点不依赖。

用 AST 而非运行期 import，避免循环依赖与副作用，CI 可静态跑。
"""

from __future__ import annotations

import ast
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[2] / "app"
AI_DIR = APP_DIR / "ai"

_FORBIDDEN = ("db", "models", "repositories", "services", "api")


def _imports_in(path: Path) -> set[str]:
    """提取一个 py 文件里所有 from X / import X 的顶层模块名。"""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            found.add(node.module)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                found.add(alias.name)
    return found


def _ai_source_files() -> list[Path]:
    return sorted(AI_DIR.rglob("*.py"))


def test_ai_layer_has_no_db_or_service_dependency() -> None:
    """AI 层不得触碰数据访问与业务层。"""
    violations: list[str] = []
    for path in _ai_source_files():
        for module in _imports_in(path):
            for forbidden in _FORBIDDEN:
                if module == f"app.{forbidden}" or module.startswith(f"app.{forbidden}."):
                    violations.append(f"{path.name}: {module}")
    assert not violations, "AI 层出现禁止依赖:\n" + "\n".join(violations)


def test_ai_layer_only_depends_on_allowed_app_modules() -> None:
    """AI 层对 app.* 的依赖只能是 ai / core。"""
    violations: list[str] = []
    for path in _ai_source_files():
        for module in _imports_in(path):
            if module.startswith("app.") and not (
                module.startswith("app.ai") or module.startswith("app.core")
            ):
                violations.append(f"{path.name}: {module}")
    assert not violations, "AI 层出现非白名单依赖:\n" + "\n".join(violations)


def test_only_ai_endpoint_depends_on_ai_layer() -> None:
    """业务端点（除 ai.py）不得依赖 app.ai。"""
    endpoints = APP_DIR / "api" / "v1" / "endpoints"
    violations: list[str] = []
    for path in sorted(endpoints.glob("*.py")):
        if path.name == "ai.py":
            continue
        if any(m.startswith("app.ai") for m in _imports_in(path)):
            violations.append(path.name)
    assert not violations, "业务端点不应依赖 AI 层: " + ", ".join(violations)


def test_ai_layer_does_not_commit() -> None:
    """AI 层不得出现 commit / rollback（事务边界只在 services）。"""
    violations: list[str] = []
    for path in _ai_source_files():
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute) and node.attr in {"commit", "rollback"}:
                violations.append(f"{path.name}: .{node.attr}")
    assert not violations, "AI 层出现事务操作:\n" + "\n".join(violations)
