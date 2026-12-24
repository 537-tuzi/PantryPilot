"""弹性：指数退避 + 抖动、熔断器、并发闸（C 组，S2-1）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §3.10.2/§3.10.4。
纯逻辑，不依赖具体 Provider 协议；同步原语便于单测，调用方在 async 中自行加锁。
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from threading import RLock

from app.core.errors import AIProviderError


def full_jitter_delay(
    attempt: int,
    *,
    base: timedelta = timedelta(milliseconds=500),
    cap: timedelta = timedelta(seconds=8),
    rng: random.Random | None = None,
) -> float:
    """AWS 全抖动退避，返回秒数。attempt 从 0 开始。"""
    if attempt < 0:
        attempt = 0
    ceiling_ms = min(cap.total_seconds() * 1000, base.total_seconds() * 1000 * (2**attempt))
    generator = rng or random
    return generator.uniform(0, ceiling_ms) / 1000.0


class BreakerState(StrEnum):
    """熔断器状态。"""

    CLOSED = "closed"
    OPEN = "open"
    HALF_OPEN = "half_open"


class CircuitOpenError(AIProviderError):
    """熔断器打开时拒绝请求。"""

    def __init__(self) -> None:
        super().__init__("模型服务暂时不可用（熔断中），请稍后重试")


@dataclass
class CircuitBreaker:
    """按 provider 维度隔离的熔断器（同步实现，调用方负责并发保护）。

    只有"上游不可用类"失败才计入熔断：连接失败、5xx、超时。
    输出不合规（422）属业务失败，不打开熔断。
    """

    fail_threshold: int = 5
    reset_timeout: timedelta = timedelta(seconds=30)
    _state: BreakerState = field(default=BreakerState.CLOSED, init=False)
    _failures: int = field(default=0, init=False)
    _opened_at: datetime | None = field(default=None, init=False)
    _probe_in_flight: bool = field(default=False, init=False)
    # FastAPI 的 sync 端点跑在线程池里，状态变更必须互斥；RLock 允许 on_failure → _trip 重入
    _lock: RLock = field(default_factory=RLock, repr=False)

    @property
    def state(self) -> BreakerState:
        """读取状态；OPEN 且已过重置时间则转为 HALF_OPEN。"""
        with self._lock:
            if (
                self._state is BreakerState.OPEN
                and self._opened_at is not None
                and datetime.now(UTC) - self._opened_at >= self.reset_timeout
            ):
                self._state = BreakerState.HALF_OPEN
            return self._state

    def before_call(self) -> None:
        """调用前检查。OPEN 直接拒绝；HALF_OPEN 只允许一个探测请求。"""
        with self._lock:
            state = self.state
            if state is BreakerState.OPEN:
                raise CircuitOpenError()
            if state is BreakerState.HALF_OPEN:
                if self._probe_in_flight:
                    raise CircuitOpenError()
                self._probe_in_flight = True

    def on_success(self) -> None:
        """成功后复位。"""
        with self._lock:
            self._state = BreakerState.CLOSED
            self._failures = 0
            self._opened_at = None
            self._probe_in_flight = False

    def on_failure(self, *, counts_toward_breaker: bool = True) -> None:
        """失败后累计。HALF_OPEN 探测失败立即重新打开。"""
        with self._lock:
            self._probe_in_flight = False
            if not counts_toward_breaker:
                return
            if self._state is BreakerState.HALF_OPEN:
                self._trip()
                return
            self._failures += 1
            if self._failures >= self.fail_threshold:
                self._trip()

    def _trip(self) -> None:
        self._state = BreakerState.OPEN
        self._opened_at = datetime.now(UTC)


class ConcurrencyGate:
    """并发闸：限制同时发起的模型请求数。"""

    def __init__(self, limit: int) -> None:
        if limit < 1:
            raise ValueError("并发上限必须 >= 1")
        self.limit = limit
        self.in_flight = 0

    def try_acquire(self) -> bool:
        if self.in_flight >= self.limit:
            return False
        self.in_flight += 1
        return True

    def release(self) -> None:
        self.in_flight = max(0, self.in_flight - 1)
