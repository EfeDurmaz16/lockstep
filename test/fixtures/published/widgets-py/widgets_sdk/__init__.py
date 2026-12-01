"""A hand-written Python SDK for widgets.yaml. It leaves an optional field out when it is not given."""
import json
import urllib.error
import urllib.request

from ._widgets import Widgets


class WidgetsError(Exception):
    def __init__(self, status_code, body):
        super().__init__("widgets: HTTP %s" % status_code)
        self.status_code = status_code
        self.body = body


class WidgetsClient:
    def __init__(self, *, base_url, token=None):
        self._base_url = base_url
        self._token = token
        self.widgets = Widgets(self)

    def _send(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(self._base_url + path, data=data, method=method)
        request.add_header("Authorization", "Bearer %s" % self._token)
        request.add_header("Accept", "application/json")
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request) as response:
                text = response.read().decode("utf-8")
        except urllib.error.HTTPError as error:
            raise WidgetsError(error.code, json.loads(error.read().decode("utf-8") or "null"))
        return json.loads(text) if text else None
