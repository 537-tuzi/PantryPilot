"""Output Parser：从模型文本抽 JSON + Pydantic 校验 + 反馈（C 组，S2-4）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §3.9.3。
纯函数，不依赖具体 Provider 协议；负责"模型返回的原始文本 → 契约对象"这一步。
"""

from __future__ import annotations

import json
import re
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from app.core.errors import AIOutputInvalidError

_FENCE_RE = re.compile(r"^\x60{3}(?:json)?\s*(.*?)\s*\x60{3}$", re.DOTALL | re.IGNORECASE)
# 部分厂商把**思考文本内联进 content**（实测 MiniMax M2.7 系：
# "<think>…思考…</think>{JSON}"；而 M3.1 放在 reasoning_content 字段）。
# 不先剥掉，后面「第一个 { 到最后一个 }」会把思考里的括号也括进来 → 解析失败。
_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_MAX_FEEDBACK_CHARS = 600
_MAX_FEEDBACK_ERRORS = 8

ModelT = TypeVar("ModelT", bound=BaseModel)


def _reject_constant(name: str) -> None:
    """拒绝 JSON 里的 NaN / Infinity：不是合法 JSON，也会破坏 Decimal 校验。"""
    raise ValueError(f"JSON 中不允许常量 {name}")


def extract_json_payload(raw_text: str) -> str:
    """从可能带围栏、前后说明文字或**内联思考**的响应中提取 JSON 片段。"""
    text = raw_text.strip()
    # 先剥掉内联的思考块（可能有多个）
    if "<think>" in text.lower():
        text = _THINK_RE.sub("", text).strip()
    fence = _FENCE_RE.match(text)
    if fence:
        return fence.group(1).strip()
    # 取第一个 { 到最后一个 } 之间的内容，容忍前后寒暄文字
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        return text[start : end + 1]
    return text


def parse_json(raw_text: str) -> Any:
    """解析模型文本为 JSON 对象，拒绝非法常量。"""
    payload = extract_json_payload(raw_text)
    try:
        return json.loads(payload, parse_constant=_reject_constant)
    except (json.JSONDecodeError, ValueError) as exc:
        raise AIOutputInvalidError("模型输出不是合法 JSON") from exc


def validation_feedback(exc: ValidationError) -> str:
    """把 Pydantic 校验错误转成可回灌给模型的精简反馈。"""
    lines: list[str] = []
    for error in exc.errors()[:_MAX_FEEDBACK_ERRORS]:
        loc = ".".join(str(part) for part in error.get("loc", ()))
        lines.append(f"{loc}: {error.get('msg', 'invalid')}")
    feedback = "\n".join(lines)
    if len(feedback) > _MAX_FEEDBACK_CHARS:
        feedback = feedback[:_MAX_FEEDBACK_CHARS] + "…"
    return feedback


def parse_typed(raw_text: str, model: type[ModelT]) -> ModelT:
    """解析并校验为契约对象；失败抛 AIOutputInvalidError（带精简反馈）。"""
    data = parse_json(raw_text)
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        raise AIOutputInvalidError(f"模型输出未通过契约校验：{validation_feedback(exc)}") from exc
