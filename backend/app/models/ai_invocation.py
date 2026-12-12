"""AI 调用审计表（append-only，只插不改）。

字段设计见 docs/research/2026-11-21-AI层落地设计调研.md §4.3.1。
归属 B 组：`app/models/**` 与 `backend/alembic/**` 只由 B 组维护，模型与迁移
必须在同一个 PR 内提交（CLAUDE.md §2、开发规范 §7）。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import UUID, uuid4

from sqlalchemy import Boolean, ForeignKey, Index, Integer, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base
from app.models.common import TimestampMixin

if TYPE_CHECKING:
    from app.models.user import User


class AIInvocation(TimestampMixin, Base):
    """一次 AI 调用的审计记录：只插入，不更新、不删除。"""

    __tablename__ = "ai_invocations"
    __table_args__ = (Index("ix_ai_invocations_user_id_created_at", "user_id", "created_at"),)

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    # provider 形如 "openai:gpt-4o-mini"，只记录标识，不落任何密钥
    provider: Mapped[str] = mapped_column(Text, nullable=False)
    model: Mapped[str] = mapped_column(Text, nullable=False)
    prompt_name: Mapped[str] = mapped_column(Text, nullable=False)
    prompt_version: Mapped[str] = mapped_column(Text, nullable=False)
    # 模板内容的 sha256：能查出「就地改了文件却没改版本号」
    prompt_checksum: Mapped[str] = mapped_column(Text, nullable=False)
    # 最终生效的结构化输出档位：strict_schema / json_object / prompt_embedded
    structured_mode: Mapped[str] = mapped_column(Text, nullable=False)
    request_hash: Mapped[str] = mapped_column(Text, nullable=False)
    result_snapshot: Mapped[Any] = mapped_column(JSONB, nullable=False)
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    usage_present: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=1)

    user: Mapped[User] = relationship(back_populates="ai_invocations")
