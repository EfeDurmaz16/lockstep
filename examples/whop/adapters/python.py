# Thin adapter over the published whop-sdk package.
# Fern 1.0.14 reads no environment variables. Lockstep passes auth explicitly.
# whop-sdk 1.0.14 already compiles in this exact Api-Version-Date. The pin keeps HTTP
# and both clients on one date when a later package moves that default.

from __future__ import annotations

class WhopPublished:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        from whop_sdk import Whop

        self.base_url = base_url
        self.token = token
        self.client = Whop(
            token=token,
            base_url=base_url,
            api_version_date="2026-08-21-1",
        )

    def getUser(self, id: str):
        return self.client.users.retrieve(str(id))
