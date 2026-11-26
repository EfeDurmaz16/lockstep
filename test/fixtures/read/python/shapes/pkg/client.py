# Synthetic fixture for the Python frontend: the shapes the evaluator reads.
import functools
import httpx
import requests as rq
from typing import Optional

from .models import Widget

BASE = "/v1"
VERSION_PATH = BASE + "/version"
TEMPLATE = "/v1/widgets/{}"

try:
    TIMEOUT = 30
except ImportError:
    TIMEOUT = 60


class Client(object):
    API_ROOT = "/api"
    session: "rq.Session"

    def __init__(self, token: str, base_url: str = "https://api.example.test") -> None:
        self.token = token
        self.widgets = Widget(self)
        self._http = httpx.Client(base_url=base_url)

    @property
    def me(self):
        return Account(self)

    @functools.cached_property
    def admin(self):
        return Admin(self)

    @staticmethod
    def version():
        return VERSION_PATH

    def paths(self, widget_id, kind, *args, page=1, size: int = 20, **kwargs):
        a = f"/widgets/{widget_id}/{kind!r:>3}/{{raw}}"
        b = "/widgets/%s/parts/%d" % (widget_id, page)
        c = "/widgets/%(id)s" % {"id": widget_id}
        d = "/widgets/{}/{kind}".format(widget_id, kind=kind)
        e = TEMPLATE.format(widget_id)
        f = "get".upper()
        g = "/a" "/b" f"/{kind}"
        return rq.get(a, params=kwargs)

    def joined(self, widget_id, segments):
        path = "/widgets/" + widget_id
        for segment in segments:
            path += "/" + segment
        return self._http.get(path)

    def chosen(self, kind):
        path = "/default"
        if kind == "a":
            path = "/a"
        elif kind == "b":
            path = "/b"
        name = kind or "none"
        size = 1 if kind else 2
        return path

    async def fetch(self, widget_id):
        url = self.API_ROOT + "/" + widget_id
        if (found := self.cache.get(url)) is not None:
            return found

        async def inner():
            return await self._http.get(url)

        handler = lambda response, ok=True: response.json()
        return await inner()

    def parts(self):
        items = []
        items.append("x")
        self.headers["Accept"] = "application/json"
        return items


class Account:
    def __init__(self, client):
        self.client = client


class Admin:
    def __init__(self, client):
        self.client = client
