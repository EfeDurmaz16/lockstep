# Synthetic. "/v1/hash/comment" must not be indexed.
"""Module docstring that names /v1/docstring/path in prose."""


class Emails:
    def get(self, email_id):
        return self._request("GET", f"/emails/{email_id}")

    def list(self):
        return self._request("GET", "/emails" "/batch")

    def raw(self):
        return rb"/raw/bytes"
