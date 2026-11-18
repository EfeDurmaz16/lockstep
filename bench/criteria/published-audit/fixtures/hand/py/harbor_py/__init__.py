"""Hand-written Harbor Python SDK 1.4.0. Lags the spec differently from the Node SDK."""
import json
import urllib.request
import urllib.parse

__version__ = "1.4.0"


class _Http:
    def __init__(self, api_key, base_url):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")

    def request(self, method, path, body=None, query=None):
        url = self.base_url + path
        if query:
            q = {k: v for k, v in query.items() if v is not None}
            if q:
                url += "?" + urllib.parse.urlencode(q)
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("accept", "application/json")
        req.add_header("authorization", "Bearer " + self.api_key)
        if data is not None:
            req.add_header("content-type", "application/json")
        with urllib.request.urlopen(req) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else {}


class Customers:
    def __init__(self, http):
        self._http = http

    def list(self):
        return self._http.request("GET", "/v1/customers")

    def get(self, customer_id):
        c = self._http.request("GET", "/v1/customers/" + urllib.parse.quote(customer_id))
        c["created"] = c.pop("created_at", None)
        return c

    def create(self, email, name, phone=None):
        return self._http.request("POST", "/v1/customers", {"email": email, "name": name, "phone": phone})

    def update(self, customer_id, **fields):
        return self._http.request("PATCH", "/v1/customers/" + urllib.parse.quote(customer_id), fields)


class Orders:
    def __init__(self, http):
        self._http = http

    def list(self, limit=None, cursor=None, status=None):
        return self._http.request("GET", "/v1/orders", query={"limit": limit, "cursor": cursor})

    def get(self, order_id):
        return self._http.request("GET", "/v1/orders/" + urllib.parse.quote(order_id))

    def create(self, customer_id):
        return self._http.request("POST", "/v1/orders", {"customer_id": customer_id})


class Shipments:
    def __init__(self, http):
        self._http = http

    def create(self, order_id, carrier=None):
        return self._http.request("POST", "/v1/shipment", {"order_id": order_id, "carrier": carrier})


class Harbor:
    def __init__(self, api_key, base_url="https://api.harbor.test"):
        http = _Http(api_key, base_url)
        self.customers = Customers(http)
        self.orders = Orders(http)
        self.shipments = Shipments(http)
