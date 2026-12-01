from urllib.parse import quote


class Widgets:
    def __init__(self, client):
        self._client = client

    def retrieve(self, widget_id):
        return self._client._send("GET", "/widgets/%s" % quote(widget_id, safe=""))

    def create(self, *, name, note=None):
        body = {"name": name}
        if note is not None:
            body["note"] = note
        return self._client._send("POST", "/widgets", body)
