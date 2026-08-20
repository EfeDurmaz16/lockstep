# Thin adapter over the published whop-sdk package.
# Official constructor requires api_key. Public GET /users/{id} accepts a dummy Bearer.
# TypeScript defaults to 2026-07-20. This package defaults to 2026-07-08-1. Pin both.

from __future__ import annotations

import sys
from pathlib import Path

_deps = Path(__file__).resolve().parent.parent / ".pydeps"
if _deps.is_dir():
    sys.path.insert(0, str(_deps))


class WhopPublished:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        from whop_sdk import Whop

        self.base_url = base_url
        self.token = token
        self.client = Whop(
            api_key=token or "unused",
            base_url=base_url,
            version="2026-07-20",
        )

    def getUser(self, id: str):
        return self.client.users.retrieve(str(id))
