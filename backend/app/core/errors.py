"""统一业务异常与错误码。

错误码与 文档/05 §8 保持一致，前端依赖 code 做分支处理。
"""

import logging
from collections.abc import Mapping
from typing import Any

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.logging import format_exception_for_log


class AppError(Exception):
    """业务异常基类。"""

    status_code = 400
    code = "VALIDATION_ERROR"

    def __init__(self, message: str, *, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details or {}


class ValidationError(AppError):
    status_code = 400
    code = "VALIDATION_ERROR"


class UnauthenticatedError(AppError):
    status_code = 401
    code = "UNAUTHENTICATED"


class ForbiddenError(AppError):
    status_code = 403
    code = "FORBIDDEN"


class ResourceNotFoundError(AppError):
    status_code = 404
    code = "RESOURCE_NOT_FOUND"


class InsufficientStockError(AppError):
    status_code = 409
    code = "INSUFFICIENT_STOCK"


class StateConflictError(AppError):
    status_code = 409
    code = "STATE_CONFLICT"


class MethodNotAllowedError(AppError):
    status_code = 405
    code = "METHOD_NOT_ALLOWED"


class HttpError(AppError):
    """未映射的 HTTP 状态；handler 会用原始状态码覆盖。"""

    code = "HTTP_ERROR"


class InternalServerError(AppError):
    status_code = 500
    code = "INTERNAL_SERVER_ERROR"


class AIOutputInvalidError(AppError):
    """模型输出未通过 Schema 或业务校验。"""

    status_code = 422
    code = "AI_OUTPUT_INVALID"


class RateLimitedError(AppError):
    status_code = 429
    code = "RATE_LIMITED"


class AIProviderError(AppError):
    """模型服务不可用或超时。"""

    status_code = 502
    code = "AI_PROVIDER_ERROR"


class AIQuotaExceededError(AppError):
    """模型服务商的额度/余额不足（如厂商 402 insufficient_balance）。

    单独成一个错误码，是因为它与「服务暂时不可用」的处理方式**完全不同**：
    余额不足时「稍后重试」没有用（要充值或换服务商），而普通的服务不可用才适合重试。
    前端按 code 分支给出可执行提示（见 frontend/src/utils/errorMap.ts）。
    """

    status_code = 402
    code = "AI_QUOTA_EXHAUSTED"


class AINotConfiguredError(AppError):
    """本实例**根本没有配置**模型服务商。

    与「配了但调用失败」必须分开：前者要**运营者**去 `.env` 配 LLM_* 三项，
    后者要查余额/密钥/网络 —— 两者给用户看的提示完全不同。
    终端用户看到的是「本实例未启用 AI」，不该让他以为「稍后重试」就有用。
    """

    status_code = 502
    code = "AI_NOT_CONFIGURED"


class AIAuthError(AppError):
    """模型服务商的鉴权失败（key 无效 / 无权限）。

    ⚠️ **刻意不用 401**：前端的全局 401 处理器会「登录已过期」并跳登录页，
    而「模型服务商的 key 失效」跟用户登录状态毫无关系，跳登录页是错的。
    """

    status_code = 502
    code = "AI_AUTH_FAILED"


class AITimeoutError(AppError):
    status_code = 504
    code = "AI_TIMEOUT"


async def app_error_handler(
    request: Request,
    exc: AppError,
    *,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    """把业务异常转换为统一错误结构，并保留协议要求的响应头。"""
    from app.core.request_id import get_request_id

    request_id = get_request_id()
    # 4xx/5xx 统一落一行结构化日志（含 request_id），排查线上问题不再靠猜；
    # 只记 method/path/code，不落请求体，避免回显敏感内容。
    # 直接调用 handler 的单元测试会用极简 scope（无 method/path 键），防御式取值。
    scope = request.scope
    logging.getLogger(__name__).info(
        "%s %s -> %s %s",
        scope.get("method", "-"),
        scope.get("path", "-"),
        exc.status_code,
        exc.code,
    )
    payload: dict[str, Any] = {
        "code": exc.code,
        "message": exc.message,
        "request_id": request_id,
    }
    if exc.details:
        payload["details"] = exc.details
    response_headers = dict(headers or {})
    response_headers["X-Request-ID"] = request_id
    return JSONResponse(
        status_code=exc.status_code,
        content=payload,
        headers=response_headers,
    )


async def request_validation_error_handler(
    request: Request, _: RequestValidationError
) -> JSONResponse:
    """Avoid returning request contents, which can include passwords, in validation errors."""
    return await app_error_handler(request, ValidationError("Request validation failed"))


async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    error_by_status = {
        401: UnauthenticatedError,
        403: ForbiddenError,
        404: ResourceNotFoundError,
        405: MethodNotAllowedError,
    }
    error_type = error_by_status.get(exc.status_code)
    if error_type is not None:
        return await app_error_handler(request, error_type(str(exc.detail)), headers=exc.headers)
    error = HttpError(str(exc.detail))
    error.status_code = exc.status_code
    return await app_error_handler(request, error, headers=exc.headers)


async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Return the public error envelope without exposing unexpected exception details."""
    logging.getLogger(__name__).error(
        "Unhandled application error\n%s", format_exception_for_log(exc)
    )
    return await app_error_handler(request, InternalServerError("Internal server error"))


async def rate_limit_exceeded_handler(request: Request, exc: Exception) -> JSONResponse:
    """把 slowapi 的 429 转成统一错误信封（前端按 code 显示「请稍后再试」）。"""
    return await app_error_handler(request, RateLimitedError("操作过于频繁，请稍后再试"))
