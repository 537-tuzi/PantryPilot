"""Context Builder：上下文最小化与提示注入防护（C 组，S2-3）。

设计依据：docs/research/2026-11-21-AI层落地设计调研.md §5.2/§5.3。
纯函数，不接触数据库——库存行由服务层按 user_id 查好后传入。

关键防御（写进代码而非 prompt）：
- 分隔符用随机 nonce 标签，防止固定分隔符被伪造逃逸；
- 用户输入与库存字段做 NFKC + 不可见字符清洗（Trojan Source 类编码绕过）；
- 库存只传最小字段集，按 (临期→过期→即将用完) 排序后截断到 40 行；
- 上下文绝不出现密钥/令牌/连接串；
- 截断必须带显式标记，不静默吃掉约束。
"""

from __future__ import annotations

import json
import secrets
import unicodedata
from dataclasses import dataclass, field
from decimal import Decimal

MAX_INVENTORY_ROWS = 40
MAX_TOTAL_CHARS = 8000
MAX_NOTE_CHARS = 500

# bidi 控制符 / 零宽字符 / Unicode tag 字符 / Hangul filler
_INVISIBLE_CHARS = frozenset(
    "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200b\u200c\u200d\ufeff\U000e0000"
)
_HANGUL_FILLERS = frozenset("ᅟᅠ")


def sanitize_text(value: str) -> str:
    """NFKC 归一 + 清理不可见字符。

    仅挡编码层绕过，挡不住语义注入；语义注入靠输出侧确定性校验兜底。
    """
    normalized = unicodedata.normalize("NFKC", value)
    cleaned = "".join(ch for ch in normalized if ch not in _INVISIBLE_CHARS)
    cleaned = "".join(ch for ch in cleaned if ch not in _HANGUL_FILLERS)
    return cleaned.strip()


def new_nonce() -> str:
    """本次请求的随机分隔符；固定分隔符会被伪造闭合标签逃逸。"""
    return secrets.token_hex(4)


def truncate(value: str, limit: int) -> str:
    """按字符数截断，保留可读省略标记。"""
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 1)] + "…"


@dataclass(frozen=True, slots=True)
class InventoryFact:
    """进入上下文的库存事实（最小字段集，状态由服务端算）。"""

    display_name: str
    quantity: Decimal
    unit: str
    expiry_date: str | None
    status: str


@dataclass(frozen=True, slots=True)
class ContextBundle:
    """一次 AI 调用的完整上下文。"""

    system: str
    user_block: str
    data_block: str
    nonce: str
    truncated: bool = False
    row_count: int = 0
    facts: list[InventoryFact] = field(default_factory=list)


def _status_rank(status: str) -> int:
    """排序：临期 → 过期 → 即将用完 → 正常。"""
    return {"expiring": 0, "expired": 1, "low": 2}.get(status, 3)


def build_context(
    system_template: str,
    *,
    text: str,
    inventory: list[InventoryFact],
    note: str | None = None,
    allergens: list[str] | None = None,
    disliked: list[str] | None = None,
    max_rows: int = MAX_INVENTORY_ROWS,
    max_chars: int = MAX_TOTAL_CHARS,
) -> ContextBundle:
    """构造带 nonce 分隔的最小化上下文。

    system_template 必须包含 `{nonce}` 占位符，用于声明该 id 的块是数据而非指令。
    """
    nonce = new_nonce()
    safe_text = truncate(sanitize_text(text), MAX_NOTE_CHARS)

    ordered = sorted(
        inventory,
        key=lambda item: (_status_rank(item.status), item.display_name),
    )
    truncated = len(ordered) > max_rows
    kept = ordered[:max_rows]

    facts = [
        InventoryFact(
            display_name=sanitize_text(item.display_name),
            quantity=item.quantity,
            unit=sanitize_text(item.unit),
            expiry_date=item.expiry_date,
            status=item.status,
        )
        for item in kept
    ]
    rows = [
        {
            "display_name": item.display_name,
            "quantity": str(item.quantity),
            "unit": item.unit,
            "expiry_date": item.expiry_date,
            "status": item.status,
        }
        for item in facts
    ]
    data: dict[str, object] = {"inventory": rows}
    if allergens:
        data["allergens"] = [sanitize_text(item) for item in allergens]
    if disliked:
        data["disliked"] = [sanitize_text(item) for item in disliked]
    if note:
        data["note"] = truncate(sanitize_text(note), MAX_NOTE_CHARS)

    data_block = json.dumps(data, ensure_ascii=False)
    if len(data_block) > max_chars:
        data_block = truncate(data_block, max_chars)
        truncated = True

    user_block = f'<data id="{nonce}">\n{data_block}\n</data id="{nonce}">\n用户输入：{safe_text}'
    if truncated:
        user_block += (
            "\n[context_truncated=true 库存或约束已被截断，请如实说明可能无法覆盖全部约束]"
        )

    system = system_template.replace("{nonce}", nonce)
    return ContextBundle(
        system=system,
        user_block=user_block,
        data_block=data_block,
        nonce=nonce,
        truncated=truncated,
        row_count=len(facts),
        facts=facts,
    )
