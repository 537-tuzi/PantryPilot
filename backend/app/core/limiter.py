"""登录/注册限流（P2 安全基建）。

slowapi 内存计数按客户端 IP 限流；默认开启，测试夹具（tests/conftest.py）里
把 ``limiter.enabled`` 置 False 以免上百次注册/登录互相触发 429。
"""

from __future__ import annotations

from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core.config import settings

limiter = Limiter(key_func=get_remote_address, enabled=settings.rate_limit_enabled)
