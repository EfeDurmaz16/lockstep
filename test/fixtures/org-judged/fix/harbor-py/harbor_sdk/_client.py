# A hand-written client for the Harbor reference API (examples/harbor/openapi.yaml), made up for tests.
import json
import urllib.request


class Customers:
    def __init__(self, client):
        self._client = client

    def list(self):
        return self._client._send("GET", "/v1/customers", None)

    def create(self, email, name=None):
        return self._client._send("POST", "/v1/customers", {"email": email, "name": name})

    def retrieve(self, customer_id):
        return self._client._send("GET", "/v1/customers/" + str(customer_id), None)

    def update(self, customer_id, name=None):
        return self._client._send("PATCH", "/v1/customers/" + str(customer_id), {"name": name})


class Orders:
    def __init__(self, client):
        self._client = client

    def list(self):
        return self._client._send("GET", "/v1/orders", None)

    def create(self, customer_id):
        return self._client._send("POST", "/v1/orders", {"customer_id": customer_id})

    def retrieve(self, order_id):
        return self._client._send("GET", "/v1/orders/" + str(order_id), None)
    # REVERT: list_items(order_id) sends GET /v1/orders/{id}/items


class Shipments:
    def __init__(self, client):
        self._client = client

    def create(self, order_id):
        return self._client._send("PUT", "/v1/shipments", {"order_id": order_id})  # PLANT: the spec declares POST

    def retrieve(self, shipment_id):
        return self._client._send("GET", "/v1/shipments/" + str(shipment_id), None)


class HarborClient:
    def __init__(self, api_key, base_url="https://api.harbor.example"):
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self.customers = Customers(self)
        self.orders = Orders(self)
        self.shipments = Shipments(self)

    def _send(self, method, path, body):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(self._base_url + path, data=data, method=method)
        request.add_header("Authorization", "Bearer " + self._api_key)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(request) as response:
            text = response.read().decode("utf-8")
        return json.loads(text) if text else None
