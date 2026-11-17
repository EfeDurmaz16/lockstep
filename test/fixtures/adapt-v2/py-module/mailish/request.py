import json
import urllib.request

import mailish


class Request:
    def __init__(self, path, params, verb):
        self.path = path
        self.params = params
        self.verb = verb

    def __class_getitem__(cls, item):
        return cls

    def perform(self):
        data = json.dumps(self.params).encode() if self.verb != "get" else None
        headers = {"Authorization": f"Bearer {mailish.api_key}", "accept": "application/json"}
        if data is not None:
            headers["content-type"] = "application/json"
        request = urllib.request.Request(f"{mailish.api_url}{self.path}", data=data, headers=headers, method=self.verb.upper())
        with urllib.request.urlopen(request) as response:
            return json.loads(response.read() or b"null")
