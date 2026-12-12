"""AI 调用审计写入（C 组，append-only）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §4.3.1；表与迁移由 B 组维护
（`app/models/ai_invocation.py`、`alembic/versions/20261212_0003_add_ai_invocations.py`）。

三条硬约束：

1. **只插入**：本模块不提供 update/delete，数据库层也由 `scripts/provision-app-role.sql`
   收回 UPDATE / DELETE / TRUNCATE，双重保证审计链不可篡改。
2. **不落敏感内容**：请求侧只存 `request_hash`（用户原话不落库）；`result_snapshot`
   只存模型返回的结构化结果。密钥永远不进这张表。
3. **不反向依赖**：AI 层不得 import `app.models` / `app.db`（见 tests/ai/test_layering.py），
   因此这里用**原生 SQL** 写入，不引入 ORM 模型。

审计写失败**绝不能影响主流程**：服务层调用 `record_invocation_safely`，异常只记日志。
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.ai.prompt_registry import render

logger = logging.getLogger(__name__)

# 结构化输出档位（设计文档 §3.9 的三档降级）
STRUCTURED_MODES = ("strict_schema", "json_object", "prompt_embedded")


@dataclass(frozen=True, slots=True)
class PromptMeta:
    """一次调用使用的 prompt 身份，用于回答"这条建议是哪个版本生成的"。"""

    name: str
    version: str
    checksum: str


def prompt_meta(name: str) -> PromptMeta:
    """取锁定版本的 prompt 身份（版本 + 内容 sha256）。"""
    rendered = render(name)
    return PromptMeta(name=rendered.name, version=rendered.version, checksum=rendered.checksum)


def _canonical_json(payload: Any) -> str:
    """稳定序列化：同一语义对象永远得到同一字符串，便于求哈希。"""
    return json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str
    )


def request_hash(payload: Any) -> str:
    """请求指纹（sha256 前 32 位）。只存指纹，不存用户原话。"""
    return hashlib.sha256(_canonical_json(payload).encode("utf-8")).hexdigest()[:32]


@dataclass(frozen=True, slots=True)
class InvocationRecord:
    """一条待写入的审计记录，字段与 ai_invocations 表一一对应。"""

    user_id: UUID
    provider: str
    model: str
    prompt_name: str
    prompt_version: str
    prompt_checksum: str
    structured_mode: str
    request_hash: str
    result_snapshot: Any
    input_tokens: int = 0
    output_tokens: int = 0
    usage_present: bool = False
    latency_ms: int = 0
    attempts: int = 1

    @classmethod
    def build(
        cls,
        *,
        user_id: UUID,
        provider: str,
        model: str,
        prompt: PromptMeta,
        structured_mode: str,
        request: Any,
        result: Any,
        usage: Any | None = None,
        latency_ms: int = 0,
        attempts: int = 1,
    ) -> InvocationRecord:
        """由服务层的观测值组装记录。

        `usage` 传 `app.ai.usage.TokenUsage`；为 None 表示网关没返回用量，
        此时 `usage_present=False`，而不是把"缺失"记成"消耗 0"。
        """
        if structured_mode not in STRUCTURED_MODES:
            structured_mode = "json_object"
        input_tokens = int(getattr(usage, "input_tokens", 0) or 0)
        output_tokens = int(getattr(usage, "output_tokens", 0) or 0)
        return cls(
            user_id=user_id,
            provider=provider,
            model=model,
            prompt_name=prompt.name,
            prompt_version=prompt.version,
            prompt_checksum=prompt.checksum,
            structured_mode=structured_mode,
            request_hash=request_hash(request),
            result_snapshot=result,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            usage_present=bool(getattr(usage, "present", False)) if usage is not None else False,
            latency_ms=max(int(latency_ms), 0),
            attempts=max(int(attempts), 1),
        )


# 只插入，不带 created_at/updated_at（由表默认值 now() 生成）。
_INSERT_SQL = text(
    """
    INSERT INTO ai_invocations (
        id, user_id, provider, model,
        prompt_name, prompt_version, prompt_checksum, structured_mode,
        request_hash, result_snapshot,
        input_tokens, output_tokens, usage_present, latency_ms, attempts
    ) VALUES (
        :id, :user_id, :provider, :model,
        :prompt_name, :prompt_version, :prompt_checksum, :structured_mode,
        :request_hash, CAST(:result_snapshot AS jsonb),
        :input_tokens, :output_tokens, :usage_present, :latency_ms, :attempts
    )
    """
)


def params_of(record: InvocationRecord) -> dict[str, Any]:
    """把记录转成 SQL 参数（给测试与调用方复用）。"""
    return {
        "id": str(uuid4()),
        "user_id": str(record.user_id),
        "provider": record.provider,
        "model": record.model,
        "prompt_name": record.prompt_name,
        "prompt_version": record.prompt_version,
        "prompt_checksum": record.prompt_checksum,
        "structured_mode": record.structured_mode,
        "request_hash": record.request_hash,
        "result_snapshot": _canonical_json(record.result_snapshot),
        "input_tokens": record.input_tokens,
        "output_tokens": record.output_tokens,
        "usage_present": record.usage_present,
        "latency_ms": record.latency_ms,
        "attempts": record.attempts,
    }


def record_invocation(session: Session, record: InvocationRecord) -> None:
    """写入一条审计记录（只插入，不提交事务——由调用方控制提交边界）。"""
    session.execute(_INSERT_SQL, params_of(record))


def record_invocation_safely(session: Session, record: InvocationRecord) -> bool:
    """尽力写入审计；失败只记日志，绝不影响主流程。返回是否写入成功。"""
    try:
        record_invocation(session, record)
        return True
    except Exception:
        logger.warning(
            "ai_invocations 写入失败（不影响主流程）：prompt=%s version=%s",
            record.prompt_name,
            record.prompt_version,
            exc_info=True,
        )
        return False


def snapshot_of(result: Any) -> Any:
    """把 Pydantic 模型/映射转成可 JSONB 存储的纯数据。"""
    if hasattr(result, "model_dump"):
        return result.model_dump(mode="json")
    if isinstance(result, Mapping):
        return dict(result)
    if isinstance(result, list):
        return [snapshot_of(item) for item in result]
    return result
