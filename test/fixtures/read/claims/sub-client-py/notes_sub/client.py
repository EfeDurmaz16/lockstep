# Synthetic fixture (no third-party code): the client adapt roots its surface at.
import json
import urllib.request


class Notes:
    def __init__(self, client):
        self._client = client

    def list(self):
        return self._client._req("GET", "/notes")

    def get(self, note_id):
        return self._client._req("GET", f"/notes/{note_id}")


class Client:
    def __init__(self, api_key, base_url="https://api.notes.test/v1"):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.notes = Notes(self)

    def _req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base_url + path, data=data, headers={"X-Api-Key": self.api_key}, method=method)
        with urllib.request.urlopen(request) as response:
            raw = response.read()
            return json.loads(raw) if raw else None
