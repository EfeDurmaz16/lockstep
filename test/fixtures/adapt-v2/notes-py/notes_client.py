"""A flat Python client: every operation is a method on one class, no resource objects.

Lockstep v1 adapt mapped 0 of 7 operations here: it looked for a resource word in a dotted
path, and a flat client has none.
"""
import json
import urllib.parse
import urllib.request


class Client:
    def __init__(self, api_key, base_url="https://api.notes.test/v1"):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")

    def _req(self, method, path, body=None, form=None, files=None, query=None):
        url = self.base_url + path
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None}, doseq=True)
        headers = {"X-Api-Key": self.api_key or "", "accept": "application/json"}
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode()
        elif form is not None:
            headers["content-type"] = "application/x-www-form-urlencoded"
            data = urllib.parse.urlencode(form).encode()
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        with urllib.request.urlopen(request) as response:
            raw = response.read()
            return json.loads(raw) if raw else None

    def list_notes(self, limit=None, tag=None):
        return self._req("GET", "/notes", query={"limit": limit, "tag": tag})

    def create_note(self, title, body=None, tags=None):
        return self._req("POST", "/notes", {"title": title, "body": body, "tags": tags})

    def get_note(self, note_id):
        return self._req("GET", f"/notes/{note_id}")

    def update_note(self, note_id, title=None, body=None):
        return self._req("PATCH", "/notes/%s" % note_id, {"title": title, "body": body})

    def delete_note(self, note_id):
        return self._req("DELETE", "/notes/{}".format(note_id))

    def upload_attachment(self, note_id, file):
        return self._req("POST", "/notes/" + note_id + "/attachments", files={"file": file})

    def login(self, username, password):
        return self._req("POST", "/login", form={"username": username, "password": password})
