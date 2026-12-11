"""token 用量统计（C 组，S2-1）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §3.10.5。
纯进程内计数器，不写库、不发请求。权威审计数据在服务端审计表（B 组负责迁移）。
部分是"使用量缺失"而非 0——用 present 标记，避免把"网关没返回"误算成"没消耗"。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from threading import Lock


@dataclass(frozen=True, slots=True)
class TokenUsage:
    """一次调用的 token 用量。"""

    input_tokens: int = 0
    output_tokens: int = 0
    present: bool = True

    @property
    def total_tokens(self) -> int:
        """总 token 数。"""
        return self.input_tokens + self.output_tokens


@dataclass(slots=True)
class UsageBucket:
    """某个 provider:model 的累计用量。"""

    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    missing_usage_calls: int = 0

    def add(self, usage: TokenUsage) -> None:
        """累加一次调用的用量。"""
        self.calls += 1
        if not usage.present:
            self.missing_usage_calls += 1
            return
        self.input_tokens += usage.input_tokens
        self.output_tokens += usage.output_tokens

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.output_tokens


@dataclass(slots=True)
class UsageRecorder:
    """进程内用量计数器（线程安全）。

    多 worker 部署时每个进程一份；权威数据在审计表，这里只做运行时可观测。
    """

    _buckets: dict[str, UsageBucket] = field(default_factory=dict)
    _lock: Lock = field(default_factory=Lock, repr=False)

    def record(self, provider_id: str, usage: TokenUsage) -> None:
        """记录一次调用。"""
        with self._lock:
            self._buckets.setdefault(provider_id, UsageBucket()).add(usage)

    def snapshot(self) -> dict[str, UsageBucket]:
        """返回当前快照（拷贝，避免调用方修改内部状态）。"""
        with self._lock:
            return {
                key: UsageBucket(
                    calls=value.calls,
                    input_tokens=value.input_tokens,
                    output_tokens=value.output_tokens,
                    missing_usage_calls=value.missing_usage_calls,
                )
                for key, value in self._buckets.items()
            }

    def totals(self) -> tuple[int, int, int]:
        """返回 (总调用数, 总 token, 缺失用量调用数)。"""
        with self._lock:
            calls = sum(b.calls for b in self._buckets.values())
            tokens = sum(b.total_tokens for b in self._buckets.values())
            missing = sum(b.missing_usage_calls for b in self._buckets.values())
        return calls, tokens, missing
