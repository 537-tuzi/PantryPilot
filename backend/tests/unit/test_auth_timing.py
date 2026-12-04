"""Login must spend password-verification time even for unknown emails."""

import pytest

from app.core.errors import UnauthenticatedError
from app.repositories.user_repository import UserRepository
from app.schemas.auth import LoginRequest
from app.services import auth_service
from app.services.auth_service import AuthService


def test_unknown_email_still_runs_password_verification(
    monkeypatch: pytest.MonkeyPatch, db_session
) -> None:
    calls: list[str] = []

    def fake_verify(password: str, password_hash: str) -> bool:
        calls.append(password_hash)
        return False

    monkeypatch.setattr(auth_service, "verify_password", fake_verify)
    monkeypatch.setattr(UserRepository, "get_by_email", lambda self, db, email: None)

    with pytest.raises(UnauthenticatedError):
        AuthService().login(
            db_session,
            LoginRequest(email="missing@example.com", password="StrongPassword1"),
        )

    assert len(calls) == 1
    assert calls[0].startswith("$argon2id$")
