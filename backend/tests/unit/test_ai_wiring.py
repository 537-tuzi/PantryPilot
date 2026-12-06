"""AI Provider 工厂接线测试。"""

from __future__ import annotations

from app.services import ai_service


class _FakeProvider:
    name = "fake"
    prompt_version = "test.v1"


def test_get_ai_provider_delegates_to_factory(monkeypatch):
    fake = _FakeProvider()
    monkeypatch.setattr(ai_service, "build_provider", lambda: fake)

    assert ai_service.get_ai_provider() is fake


def test_get_ai_provider_returns_none_when_unconfigured(monkeypatch):
    monkeypatch.setattr(ai_service, "build_provider", lambda: None)

    assert ai_service.get_ai_provider() is None
