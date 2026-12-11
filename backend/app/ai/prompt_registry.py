"""Prompt Registry：版本锁定 + sha256 审计（C 组，S2-2）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §4.2。
prompt 内容在 app/ai/prompts.py 中作为常量维护；本模块负责版本标识、
渲染与内容校验和，回答"这条建议是哪个 prompt 哪个版本生成的"。
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass

from app.ai import prompts

# 锁定版本：改动 prompt 语义时新增版本并在这里改锁。
LOCKED_VERSIONS: dict[str, str] = {
    "ingredient_draft": "v1",
    "meal_plan": "v1",
}

_PLACEHOLDER_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")


class PromptNotFoundError(LookupError):
    """prompt 名称不存在。"""


class MissingVariableError(KeyError):
    """模板缺少必需变量。"""


@dataclass(frozen=True, slots=True)
class RenderedPrompt:
    """prompt 模板及其版本信息。"""

    name: str
    version: str
    system: str
    user: str
    checksum: str
    """system+user 模板内容的 sha256，用于审计链。"""


# (模板正文, 版本常量)
_PROMPTS: dict[str, tuple[str, str]] = {
    "ingredient_draft": (prompts._INGREDIENT_DRAFT_SYSTEM_V1, prompts.INGREDIENT_DRAFT_VERSION),
    "meal_plan": (prompts._MEAL_PLAN_SYSTEM_V1, prompts.MEAL_PLAN_VERSION),
}


def locked_version(name: str) -> str:
    """返回锁定版本；未登记的名称抛 PromptNotFoundError。"""
    if name not in LOCKED_VERSIONS:
        raise PromptNotFoundError(f"未登记的 prompt: {name}")
    return LOCKED_VERSIONS[name]


def checksum(text: str) -> str:
    """prompt 内容的 sha256（前 16 位，够审计且短）。"""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def get_prompt(name: str) -> tuple[str, str]:
    """按锁定版本取 (system_template, user_builder 标识)。"""
    version = locked_version(name)
    key = f"{name}.{version}"
    if name not in _PROMPTS:
        raise PromptNotFoundError(f"未找到 prompt 内容: {key}")
    template, template_version = _PROMPTS[name]
    # 锁定版本与内容版本常量一致，防止"改了没升版"导致审计链错乱
    if template_version != f"{name}.{version}":
        raise PromptNotFoundError(f"prompt 版本不一致: {template_version} != {name}.{version}")
    return template, key


def render(name: str, *, variables: dict[str, str] | None = None) -> RenderedPrompt:
    """渲染一个 prompt 并返回审计信息。

    prompts.py 里的 system 模板不含 {{var}} 占位符（数据在 user 消息里），
    但保留占位符替换能力供未来扩展；单次替换，不二次扫描替换结果。
    """
    template, key = get_prompt(name)
    version = locked_version(name)
    rendered = template
    if variables:
        found = set(_PLACEHOLDER_RE.findall(template))

        def replace(match: re.Match[str]) -> str:
            var = match.group(1)
            if var not in variables:
                raise MissingVariableError(f"prompt {key} 缺少变量: {var}")
            return variables[var]

        rendered = _PLACEHOLDER_RE.sub(replace, template)
        unknown = set(variables) - found
        if unknown:
            raise MissingVariableError(f"prompt {key} 未提供占位符的变量: {sorted(unknown)}")
    return RenderedPrompt(
        name=name,
        version=version,
        system=rendered,
        user=key,
        checksum=checksum(template),
    )
