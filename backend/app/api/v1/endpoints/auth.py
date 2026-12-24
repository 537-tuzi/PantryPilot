"""Registration and login endpoints."""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.orm import Session

from app.core.limiter import limiter
from app.db.session import get_db
from app.schemas.auth import LoginRequest, RegisterRequest, TokenResponse
from app.services.auth_service import AuthService

router = APIRouter(prefix="/auth", tags=["auth"])

# 未知邮箱已用假哈希对齐耗时（防枚举时序侧信道），但**爆破**必须靠限流挡：
# 按客户端 IP 限次，超出返回 429 RATE_LIMITED。
REGISTER_RATE = "10/minute"
LOGIN_RATE = "5/minute"


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit(REGISTER_RATE)
def register(
    request: Request,
    payload: RegisterRequest,
    db: Annotated[Session, Depends(get_db)],
) -> TokenResponse:
    return AuthService().register(db, payload)


@router.post("/login", response_model=TokenResponse)
@limiter.limit(LOGIN_RATE)
def login(
    request: Request,
    payload: LoginRequest,
    db: Annotated[Session, Depends(get_db)],
) -> TokenResponse:
    return AuthService().login(db, payload)
