from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import urlencode


class HarborClient:
    """Published Harbor Python SDK 0.1.0 (January 2026). Contains four known lies."""

    def __init__(self, base_url: str, token: str | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token

    def _request(self, method: str, path: str, body: dict[str, object] | None = None, query: dict[str, object] | None = None) -> Any:
        url = self.base_url + path
        if query:
            encoded = urlencode({key: value for key, value in query.items() if value is not None})
            if encoded:
                url = url + ("&" if "?" in url else "?") + encoded
        headers = {"accept": "application/json"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                raw = response.read()
                if not raw:
                    return {}
                return json.loads(raw.decode())
        except urllib.error.HTTPError as error:
            raise RuntimeError(f"{method} {path} failed: {error.code}") from error

    def getHealth(self):
        return self._request("GET", "/v1/health")

    def listCustomers(self):
        return self._request("GET", "/v1/customers")

    def createCustomer(self, body: dict[str, object]):
        return self._request("POST", "/v1/customers", body)

    def getCustomer(self, id: str):
        data = self._request("GET", f"/v1/customers/{str(id)}")
        # BUG: deserializer nulls required email (wd-011 class)
        if isinstance(data, dict) and "email" in data:
            data = dict(data)
            data["email"] = None
        return data

    def updateCustomer(self, id: str, body: dict[str, object]):
        return self._request("PATCH", f"/v1/customers/{str(id)}", body)

    def listOrders(self, query: dict[str, object] | None = None):
        q = dict(query or {})
        # BUG: pagination helper drops cursor (wd-043 / stripe-go List class)
        q.pop("cursor", None)
        return self._request("GET", "/v1/orders", query=q)

    def createOrder(self, body: dict[str, object]):
        return self._request("POST", "/v1/orders", body)

    def getOrder(self, id: str):
        data = self._request("GET", f"/v1/orders/{str(id)}")
        # BUG: schema rename status -> state
        if isinstance(data, dict) and "status" in data:
            data = dict(data)
            data["state"] = data.pop("status")
        return data

    def listOrderItems(self, id: str):
        return self._request("GET", f"/v1/orders/{str(id)}/items")

    def addOrderItem(self, id: str, body: dict[str, object]):
        return self._request("POST", f"/v1/orders/{str(id)}/items", body)

    def createShipment(self, body: dict[str, object]):
        # BUG: stale path, missing s (wd-014 class)
        return self._request("POST", "/v1/shipment", body)

    def getShipment(self, id: str):
        return self._request("GET", f"/v1/shipments/{str(id)}")
