"""评测集数据结构与加载（C 组，S2-7）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §8.2。
一份 case 两个消费者：CI 的 mock 路径用 provider_script；L3 真实抽样忽略脚本。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_CASES_DIR = Path(__file__).resolve().parent / "cases"


@dataclass(frozen=True, slots=True)
class EvalCase:
    """单条评测用例。"""

    id: str
    scenario: str
    kind: str
    title: str
    prompt_version: str
    input: dict[str, Any]
    provider_script: list[dict[str, Any]]
    expect: dict[str, Any]


def load_cases() -> list[EvalCase]:
    """加载并排序全部 case；id 排序保证顺序稳定。"""
    cases: list[EvalCase] = []
    for path in sorted(_CASES_DIR.glob("*.json")):
        raw = json.loads(path.read_text(encoding="utf-8"))
        for item in raw:
            cases.append(
                EvalCase(
                    id=item["id"],
                    scenario=item["scenario"],
                    kind=item["kind"],
                    title=item["title"],
                    prompt_version=item["prompt_version"],
                    input=item["input"],
                    provider_script=item["provider_script"],
                    expect=item["expect"],
                )
            )
    return sorted(cases, key=lambda case: case.id)
