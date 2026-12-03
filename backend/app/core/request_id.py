"""请求上下文：request_id 贯穿日志与错误响应（NFR-008）。"""

import re
from contextvars import ContextVar
from uuid import uuid4

_request_id: ContextVar[str] = ContextVar("request_id", default="")
_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def set_request_id(value: str | None = None) -> str:
    """设置当前请求的 request_id，返回最终值。

    客户端传入的值只接受 1~64 位安全字符；非法或超长时重新生成，避免日志注入与
    无界长度进入日志和响应头。
    """
    candidate = value.strip() if value else ""
    rid = candidate if _REQUEST_ID_PATTERN.fullmatch(candidate) else uuid4().hex
    _request_id.set(rid)
    return rid


def get_request_id() -> str:
    """返回当前请求的 request_id。"""
    return _request_id.get()
