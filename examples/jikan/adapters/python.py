# Thin adapter over the published jikanpy package.
# Lockstep calls getAnime. The package still talks to retired /v3.

from __future__ import annotations


class JikanPublished:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        from jikanpy import Jikan

        self.base_url = base_url
        self.token = token
        self.client = Jikan()

    def getAnime(self, id: int | str):
        return self.client.anime(int(id))
