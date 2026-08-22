# Thin adapter. Lockstep calls operation ids on this class.
# Wire each method to the customer's published PyPI package. Do not regenerate a replacement SDK.
# See examples/jikan/adapters/python.py for a finished adapter.

from __future__ import annotations


class CustomerClient:
    def __init__(self, base_url: str, token: str | None = None) -> None:
        self.base_url = base_url
        self.token = token

    def listThings(self):
        raise NotImplementedError("wire listThings to the published Python SDK")
