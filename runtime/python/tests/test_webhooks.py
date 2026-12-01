"""The declared HMAC schemes a kit's lockstep.yaml can name (webhooks.signature), through verify_hmac_webhook.

runtime/testdata/webhook-schemes.json holds the cases in the shape of the pure vectors: hmac-sha256 and
hmac-sha512, a literal signature prefix such as `v1=`, the timestamp tolerance, repeated headers and templates
that name a field twice. TypeScript and Go run the same file.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

import pytest

from lockstep_runtime import WebhookVerificationError, verify_hmac_webhook

ROOT = Path(__file__).resolve().parents[3]
CASES: List[Dict[str, Any]] = json.loads((ROOT / "runtime" / "testdata" / "webhook-schemes.json").read_text(encoding="utf-8"))


class _Pairs:
    """Headers as a server sees them: one (name, value) pair per line, so a name can repeat."""

    def __init__(self, raw: Dict[str, Any]) -> None:
        self._pairs: List[Tuple[str, str]] = [(name, item) for name, value in raw.items() for item in (value if isinstance(value, list) else [value])]

    def items(self) -> Iterator[Tuple[str, str]]:
        return iter(self._pairs)


def _verify(given: Dict[str, Any], **changes: Any) -> object:
    arguments: Dict[str, Any] = dict(
        payload=given["body"], headers=_Pairs(given["headers"]), secret=given["secret"], signature_header=given["signatureHeader"],
        timestamp_header=given.get("timestampHeader"), signed_content=given["signedContent"], encoding=given["encoding"],
        algorithm=given["scheme"], prefix=given.get("prefix", ""), tolerance_s=given["toleranceS"], now=given["nowS"],
    )
    arguments.update(changes)
    return verify_hmac_webhook(**arguments)


def test_the_case_file_covers_sha512_and_prefixes() -> None:
    assert len(CASES) >= 25
    assert any(case["input"]["scheme"] == "hmac-sha512" and case["expect"]["valid"] for case in CASES)
    assert any(case["input"].get("prefix") == "v1=" and case["expect"]["valid"] for case in CASES)


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_scheme_case(case: Dict[str, Any]) -> None:
    expect = case["expect"]
    try:
        _verify(case["input"])
    except WebhookVerificationError as error:
        assert not expect["valid"], f"refused ({error.reason}) a valid delivery"
        assert error.reason == expect["reason"]
        return
    assert expect["valid"], "accepted an invalid delivery"


def _case(name: str) -> Dict[str, Any]:
    return next(case["input"] for case in CASES if case["id"] == f"unit/webhook-{name}")


def test_bytes_and_a_plain_mapping_verify_and_return_the_payload() -> None:
    given = _case("sha512-prefix-valid")
    expected = json.loads(given["body"])
    assert _verify(given, payload=given["body"].encode()) == expected
    assert _verify(given, headers=dict(given["headers"])) == expected


def test_an_unknown_algorithm_is_refused_not_defaulted() -> None:
    with pytest.raises(WebhookVerificationError) as caught:
        _verify(_case("sha512-valid"), algorithm="hmac-md5")
    assert caught.value.reason == "signature"


def test_a_verified_body_that_is_not_json_is_refused() -> None:
    with pytest.raises(WebhookVerificationError):
        _verify(_case("prefix-valid"), payload="not json")


def test_a_rejection_never_carries_the_secret_or_the_signature() -> None:
    given = _case("tampered-body")
    with pytest.raises(WebhookVerificationError) as caught:
        _verify(given)
    text = f"{caught.value!s} {caught.value!r}"
    assert given["secret"] not in text
    assert given["headers"]["x-hook-signature"] not in text
