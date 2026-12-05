"""The shared pure vectors (runtime/vectors/pure/*.json): webhook signatures, redaction, query styles, backoff
bounds and path encoding, checked against this runtime with no socket.

`lockstep vectors run --pure --target python` runs this file with LOCKSTEP_PURE_VECTORS naming the case
directory; under plain pytest it reads the repository's copy.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import parse_qs, urlsplit

import pytest

from lockstep_runtime import ValidationError, WebhookVerificationError, runtime_contract, verify_hmac_webhook, verify_webhook
from lockstep_runtime._redact import REDACTED, Redactor, scrub
from lockstep_runtime._request import encode_path, serialize_param
from lockstep_runtime._retry import retry_delay_ms

ROOT = Path(__file__).resolve().parents[3]
CASES = Path(os.environ.get("LOCKSTEP_PURE_VECTORS") or ROOT / "runtime" / "vectors" / "pure")
CONTRACT = runtime_contract(json.loads((ROOT / "runtime" / "contract.json").read_text(encoding="utf-8")))


def _cases() -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for path in sorted(CASES.glob("*.json")):
        out.extend(json.loads(path.read_text(encoding="utf-8")))
    return out


ALL = _cases()


def test_the_case_directory_has_every_kind() -> None:
    assert {case["kind"] for case in ALL} == {"webhook", "redact", "query", "backoff", "path"}


def _webhook(case: Dict[str, Any]) -> None:
    given, expect = case["input"], case["expect"]
    try:
        if given["scheme"] == "standard-webhooks":
            verify_webhook(payload=given["body"], headers=given["headers"], secret=given["secret"], tolerance_s=given["toleranceS"], now=given["nowS"])
        else:
            verify_hmac_webhook(
                payload=given["body"], headers=given["headers"], secret=given["secret"], signature_header=given["signatureHeader"], timestamp_header=given.get("timestampHeader"),
                signed_content=given.get("signedContent", "{body}"), encoding=given.get("encoding", "hex"), tolerance_s=given["toleranceS"], now=given["nowS"],
            )
    except WebhookVerificationError as error:
        assert not expect["valid"], f"{case['id']}: refused ({error.reason}) a valid delivery"
        assert error.reason == expect["reason"], f"{case['id']}: reason {error.reason}, expected {expect['reason']}"
        return
    assert expect["valid"], f"{case['id']}: accepted an invalid delivery"


def _dotted(value: Any, path: str) -> Any:
    for part in path.split("."):
        value = value[part]
    return value


def _redact(case: Dict[str, Any]) -> None:
    given, expect = case["input"], case["expect"]
    redactor = Redactor(CONTRACT, given.get("credentialHeaders", ()))
    if "headers" in given:
        out: Any = redactor.headers(given["headers"])
        for name in expect.get("redacted", []):
            assert out[name] == REDACTED, case["id"]
        for name, value in expect.get("kept", {}).items():
            assert out[name] == value, case["id"]
        text = json.dumps(out)
    elif "url" in given:
        url = redactor.url(given["url"])
        pairs = parse_qs(urlsplit(url).query)
        for name in expect.get("redacted", []):
            assert pairs[name] == [REDACTED], case["id"]
        for name, value in expect.get("kept", {}).items():
            assert pairs[name] == [value], case["id"]
        text = url
    elif "body" in given:
        out = redactor.body(given["body"])
        for name in expect.get("redacted", []):
            assert _dotted(out, name) == REDACTED, case["id"]
        for name, value in expect.get("kept", {}).items():
            assert _dotted(out, name) == value, case["id"]
        text = json.dumps(out)
    else:
        text = scrub(given["message"], [given["secret"]])
    for secret in expect.get("excludes", []):
        assert secret not in text, f"{case['id']}: {secret} survived"
    for kept in expect.get("includes", []):
        assert kept in text, case["id"]


def _query(case: Dict[str, Any]) -> None:
    pairs: List[List[str]] = []
    for param in case["input"]["params"]:
        for name, value in serialize_param(param["name"], param["value"], param.get("style", "form"), param.get("explode", True), param.get("nullable", False)):
            pairs.append([name, value])
    assert pairs == case["expect"]["pairs"], case["id"]


def _backoff(case: Dict[str, Any]) -> None:
    given, expect = case["input"], case["expect"]
    now = given["nowMs"] / 1000.0 if "nowMs" in given else None
    for rand in (0.0, 0.5, 0.999999):
        delay = retry_delay_ms(given["attempt"], given["headers"], CONTRACT.retry, now, lambda value=rand: value)
        assert expect["minMs"] - 0.001 <= delay <= expect["maxMs"] + 0.001, f"{case['id']}: {delay} ms"


def _path(case: Dict[str, Any]) -> None:
    given, expect = case["input"], case["expect"]
    if "error" in expect:
        with pytest.raises(ValidationError):
            encode_path(given["template"], given["values"])
    else:
        assert encode_path(given["template"], given["values"]) == expect["path"], case["id"]


RUNNERS = {"webhook": _webhook, "redact": _redact, "query": _query, "backoff": _backoff, "path": _path}


@pytest.mark.parametrize("case", ALL, ids=[case["id"] for case in ALL])
def test_pure_vector(case: Dict[str, Any]) -> None:
    RUNNERS[case["kind"]](case)
