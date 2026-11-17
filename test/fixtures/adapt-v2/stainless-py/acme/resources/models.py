from .._resource import SyncAPIResource
from .._utils import path_template


class Models(SyncAPIResource):
    def retrieve(self, model, *, extra_headers=None, timeout=None):
        if not model:
            raise ValueError("model")
        return self._get(path_template("/models/{model}", model=model), options={"headers": extra_headers})


class AsyncModels(SyncAPIResource):
    async def retrieve(self, model, *, extra_headers=None):
        return await self._get(path_template("/models/{model}", model=model), options={"headers": extra_headers})
