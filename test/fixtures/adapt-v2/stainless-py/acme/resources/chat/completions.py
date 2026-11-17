from typing import overload

from ..._resource import SyncAPIResource
from ..._utils import maybe_transform, omit


class Completions(SyncAPIResource):
    @overload
    def create(self, *, messages, model, stream=False, extra_headers=None): ...

    @overload
    def create(self, *, stream, messages, model, extra_headers=None): ...

    def create(self, *, messages, model, stream=omit, temperature=omit, extra_headers=None):
        return self._post("/chat/completions", body=maybe_transform({"messages": messages, "model": model, "stream": stream, "temperature": temperature}, dict))
