import json
import urllib.request
from functools import cached_property


class Acme:
    def __init__(self, *, api_key=None, base_url=None, websocket_base_url=None, webhook_secret=None, _strict_response_validation=False):
        self.api_key = api_key or ""
        self.base_url = (base_url or "https://api.acme.test/v1").rstrip("/")

    @cached_property
    def completions(self):
        from .resources.completions import Completions

        return Completions(self)

    @cached_property
    def chat(self):
        from .resources.chat.chat import Chat

        return Chat(self)

    @cached_property
    def models(self):
        from .resources.models import Models

        return Models(self)

    def _send(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        headers = {"authorization": "Bearer " + self.api_key, "content-type": "application/json"}
        request = urllib.request.Request(self.base_url + path, data=data, headers=headers, method=method)
        with urllib.request.urlopen(request) as response:
            raw = response.read()
            return json.loads(raw) if raw else None

    def get(self, path, *, options=None):
        return self._send("GET", path)

    def post(self, path, *, body=None, options=None):
        return self._send("POST", path, body)


class AsyncAcme:
    def __init__(self, *, api_key=None, base_url=None):
        self.api_key = api_key
        self.base_url = base_url

    @cached_property
    def models(self):
        from .resources.models import AsyncModels

        return AsyncModels(self)
