"""Request IDs are bounded and sanitized before entering logs or response headers."""

import re

from app.core.request_id import get_request_id, set_request_id

GENERATED_ID = re.compile(r"^[0-9a-f]{32}$")


def test_valid_request_id_is_preserved() -> None:
    assert set_request_id("req-123_ABC.def") == "req-123_ABC.def"
    assert get_request_id() == "req-123_ABC.def"


def test_invalid_or_oversized_request_id_is_replaced() -> None:
    for value in ("bad value", "x" * 65, "<script>", "", None):
        rid = set_request_id(value)
        assert rid != value
        assert GENERATED_ID.fullmatch(rid)
        assert get_request_id() == rid
