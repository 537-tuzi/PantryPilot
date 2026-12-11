"""L1 弹性层测试（C 组，S2-1）：退避、熔断、并发闸。"""

from __future__ import annotations

import random
from datetime import timedelta

import pytest

from app.ai.resilience import (
    BreakerState,
    CircuitBreaker,
    CircuitOpenError,
    ConcurrencyGate,
    full_jitter_delay,
)


def test_full_jitter_bounded_and_grows() -> None:
    rng = random.Random(42)
    small = [full_jitter_delay(0, rng=rng) for _ in range(20)]
    large = [full_jitter_delay(3, rng=rng) for _ in range(20)]
    assert max(small) <= 0.5
    assert max(large) <= 8.0
    assert max(large) > max(small)


def test_circuit_opens_at_threshold() -> None:
    breaker = CircuitBreaker(fail_threshold=3)
    for _ in range(3):
        breaker.on_failure()
    assert breaker.state is BreakerState.OPEN
    with pytest.raises(CircuitOpenError):
        breaker.before_call()


def test_circuit_success_resets() -> None:
    breaker = CircuitBreaker(fail_threshold=2)
    breaker.on_failure()
    breaker.on_success()
    assert breaker.state is BreakerState.CLOSED
    breaker.before_call()


def test_business_failure_does_not_count() -> None:
    breaker = CircuitBreaker(fail_threshold=1)
    breaker.on_failure(counts_toward_breaker=False)
    assert breaker.state is BreakerState.CLOSED


def test_circuit_half_open_allows_one_probe() -> None:
    breaker = CircuitBreaker(fail_threshold=1, reset_timeout=timedelta(seconds=0))
    breaker.on_failure()
    assert breaker.state is BreakerState.HALF_OPEN
    breaker.before_call()
    with pytest.raises(CircuitOpenError):
        breaker.before_call()


def test_concurrency_gate() -> None:
    gate = ConcurrencyGate(2)
    assert gate.try_acquire()
    assert gate.try_acquire()
    assert not gate.try_acquire()
    gate.release()
    assert gate.try_acquire()


def test_concurrency_gate_rejects_zero() -> None:
    with pytest.raises(ValueError):
        ConcurrencyGate(0)
