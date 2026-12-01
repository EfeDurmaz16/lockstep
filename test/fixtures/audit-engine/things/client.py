"""A hand-written Python client of the Things API (test/fixtures/engine/things.yaml)."""
import json
import urllib.error
import urllib.request

CAPABILITIES = {"responseMap": "identity", "bodyComplete": True}


class ThingsError(Exception):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


class ThingsClient:
    def __init__(self, base_url, token=None):
        self.base_url = base_url.rstrip("/")
        self.token = token

    def _request(self, method, path, body=None):
        headers = {"accept": "application/json"}
        if self.token:
            headers["authorization"] = "Bearer " + self.token
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        request = urllib.request.Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                raw = response.read()
                return json.loads(raw.decode()) if raw else None
        except urllib.error.HTTPError as error:
            raise ThingsError("%s %s failed: %d" % (method, path, error.code), error.code) from error

    def listThings(self):
        return self._request("GET", "/things")

    def createThing(self, body):
        return self._request("POST", "/things", body)

    def getThing(self, id):
        return self._request("GET", "/things/" + str(id))

    def deleteThing(self, id):
        return self._request("DELETE", "/things/" + str(id))
