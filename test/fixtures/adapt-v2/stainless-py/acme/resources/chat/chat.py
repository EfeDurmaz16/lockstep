from functools import cached_property

from ..._resource import SyncAPIResource


class Chat(SyncAPIResource):
    @cached_property
    def completions(self):
        from .completions import Completions

        return Completions(self._client)
