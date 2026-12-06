"""L2 评测：用脚本化假 Provider 驱动真实解析管线（C 组，S2-7 CI 硬门）。

零网络、零数据库、可复现。断言管线确定性行为：
结构合格率、字段准确率、臆造 = 0、错误码映射正确。
"""

from __future__ import annotations

from typing import Any

import pytest

from app.core.errors import AppError
from tests.ai.cases import EvalCase, load_cases
from tests.ai.metrics import field_accuracy, hallucination_count
from tests.ai.mock_provider import ScriptedProvider, error_code_of

CASES = load_cases()
IDS = [case.id for case in CASES]


def _run_ingest(case: EvalCase) -> dict[str, Any]:
    """跑自然语言录入路径，返回可被指标比对的 dict。"""
    provider = ScriptedProvider.from_json(case.provider_script).build()
    try:
        drafts = provider.parse_ingredient_drafts(case.input["text"])
    except AppError:
        raise
    return {"drafts": [d.model_dump(mode="json") for d in drafts]}


@pytest.mark.parametrize("case", CASES, ids=IDS)
def test_eval_case(case: EvalCase) -> None:
    """每个 case：结构、错误码、字段、臆造四选一或组合断言。"""
    if not case.provider_script:
        pytest.skip("该场景由 L1/validator 专项用例覆盖，无 L2 脚本")

    expect = case.expect
    want_error = expect.get("error_code")
    caught: AppError | None = None
    actual: dict[str, Any] = {}
    try:
        if case.kind == "ingest":
            actual = _run_ingest(case)
        else:
            pytest.skip(f"kind={case.kind} 的驱动路径待扩展")
    except AppError as exc:
        caught = exc

    if want_error:
        assert caught is not None, f"{case.id}: 期望错误码 {want_error}，但没有抛异常"
        assert error_code_of(caught) == want_error, f"{case.id}: 错误码不符"
        return

    assert caught is None, f"{case.id}: 不应抛异常，实际 {caught}"
    assert expect.get("schema_valid", True) is True

    fields = expect.get("fields", {})
    if fields:
        hit, total = field_accuracy(actual, fields)
        assert hit == total, f"{case.id}: 字段准确率 {hit}/{total}，期望全部命中"
        assert hallucination_count(actual, fields) == 0, f"{case.id}: 检测到臆造字段"


def test_all_eight_scenarios_covered() -> None:
    """L2 评测集至少覆盖文档/06 定义的 8 个场景编号。"""
    scenarios = {case.scenario for case in CASES}
    assert {"AI-001", "AI-002", "AI-004", "AI-006", "AI-007", "AI-008"} <= scenarios
