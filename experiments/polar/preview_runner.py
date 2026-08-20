"""Call polar-sdk 1.0.0a17 (polar.v2026_04) and print JSON. Never print the token."""

from __future__ import annotations

import dataclasses
import json
import os
import sys
import time

WIRE: list[dict] = []


def _record(method, url, headers, status, resp_headers, resp_body, ms, error=None):
    safe_headers = {}
    for key, value in (headers or {}).items():
        name = str(key).lower()
        if name in {"authorization", "cookie", "set-cookie", "x-api-key"}:
            safe_headers[name] = "REDACTED"
        else:
            safe_headers[name] = value
    WIRE.append(
        {
            "method": method,
            "url": str(url),
            "requestHeaders": safe_headers,
            "status": status,
            "responseHeaders": {str(k).lower(): v for k, v in (resp_headers or {}).items()},
            "responseBody": resp_body,
            "ms": ms,
            "error": error,
        }
    )


def _install_wire():
    import httpx

    send = httpx.Client.send

    def wrapped(self, request, **kwargs):
        started = time.time()
        try:
            resp = send(self, request, **kwargs)
        except Exception as exc:
            _record(
                getattr(request, "method", "GET"),
                getattr(request, "url", ""),
                dict(getattr(request, "headers", {}) or {}),
                None,
                {},
                None,
                int((time.time() - started) * 1000),
                str(exc),
            )
            raise
        parsed = None
        try:
            parsed = resp.json()
        except Exception:
            parsed = resp.text[:2000] if getattr(resp, "text", None) else None
        _record(
            request.method,
            request.url,
            dict(request.headers),
            resp.status_code,
            dict(resp.headers),
            parsed,
            int((time.time() - started) * 1000),
        )
        return resp

    httpx.Client.send = wrapped


def dump(value):
    if dataclasses.is_dataclass(value):
        return {field.name: dump(getattr(value, field.name)) for field in dataclasses.fields(value)}
    if isinstance(value, list):
        return [dump(item) for item in value]
    if isinstance(value, dict):
        return {key: dump(item) for key, item in value.items()}
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def call(polar, step):
    resource = getattr(polar, step["resource"])
    method = getattr(resource, step["method"])
    if step.get("positional"):
        return method(*step["positional"], **step.get("kwargs", {}))
    return method(**step.get("kwargs", {}))


def main() -> int:
    token = os.environ.get("LOCKSTEP_TOKEN") or os.environ.get("POLAR_ACCESS_TOKEN")
    if not token:
        sys.stderr.write("missing LOCKSTEP_TOKEN\n")
        return 2
    if os.environ.get("POLAR_ENVIRONMENT", "sandbox") != "sandbox":
        sys.stderr.write("refusing non-sandbox Polar\n")
        return 2
    _install_wire()
    from polar.v2026_04 import Polar

    polar = Polar(access_token=token, environment="sandbox")
    steps = json.loads(sys.stdin.read())
    out = []
    for step in steps:
        WIRE.clear()
        try:
            value = call(polar, step)
            out.append({"id": step["id"], "ok": True, "value": dump(value), "wire": list(WIRE)})
        except Exception as error:
            out.append({"id": step["id"], "ok": False, "error": str(error), "wire": list(WIRE)})
    json.dump(
        {
            "package": "polar-sdk",
            "version": getattr(__import__("polar"), "__version__", "1.0.0a17"),
            "importPath": "polar.v2026_04",
            "apiVersion": getattr(polar, "version", "2026-04"),
            "rows": out,
        },
        sys.stdout,
    )
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
