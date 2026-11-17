from .._resource import SyncAPIResource
from .._utils import maybe_transform, omit


class Completions(SyncAPIResource):
    def create(self, *, model, prompt, max_tokens=omit, extra_headers=None):
        return self._post("/completions", body=maybe_transform({"model": model, "prompt": prompt, "max_tokens": max_tokens}, dict))
