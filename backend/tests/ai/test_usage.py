"""token 用量统计测试（C 组，S2-1）。"""

from __future__ import annotations

from app.ai.usage import TokenUsage, UsageBucket, UsageRecorder


def test_token_usage_total() -> None:
    usage = TokenUsage(input_tokens=10, output_tokens=5)
    assert usage.total_tokens == 15


def test_bucket_accumulates() -> None:
    bucket = UsageBucket()
    bucket.add(TokenUsage(10, 5))
    bucket.add(TokenUsage(20, 7))
    assert bucket.calls == 2
    assert bucket.input_tokens == 30
    assert bucket.output_tokens == 12
    assert bucket.total_tokens == 42


def test_bucket_tracks_missing_usage() -> None:
    bucket = UsageBucket()
    bucket.add(TokenUsage(present=False))
    assert bucket.calls == 1
    assert bucket.missing_usage_calls == 1
    assert bucket.input_tokens == 0


def test_recorder_separates_providers() -> None:
    recorder = UsageRecorder()
    recorder.record("openai:gpt-4o", TokenUsage(10, 5))
    recorder.record("deepseek:v3", TokenUsage(20, 3))
    snap = recorder.snapshot()
    assert set(snap) == {"openai:gpt-4o", "deepseek:v3"}
    assert snap["openai:gpt-4o"].total_tokens == 15


def test_recorder_totals() -> None:
    recorder = UsageRecorder()
    recorder.record("p1", TokenUsage(10, 5))
    recorder.record("p2", TokenUsage(present=False))
    calls, tokens, missing = recorder.totals()
    assert calls == 2
    assert tokens == 15
    assert missing == 1


def test_snapshot_is_copy() -> None:
    recorder = UsageRecorder()
    recorder.record("p1", TokenUsage(10, 5))
    snap = recorder.snapshot()
    snap["p1"].calls = 999
    assert recorder.totals()[0] == 1
