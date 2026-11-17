# Trimmed from jikanpy 4.3.2 (MIT, see ../LICENSE) for lockstep adapt tests: docstrings and most
# endpoints removed, code otherwise as published.
import json
from typing import Optional, Dict, Mapping, Union, Any, TypeVar
import aiohttp
import simplejson
from jikanpy import utils
from jikanpy.exceptions import APIException, DeprecatedEndpoint
AioJikanT = TypeVar('AioJikanT', bound='AioJikan')

class AioJikan:

    def __init__(self, selected_base: Optional[str]=None, session: Optional[aiohttp.ClientSession]=None) -> None:
        self.base = utils.BASE_URL if selected_base is None else selected_base.rstrip('/ ')
        self.session = session

    async def close(self) -> None:
        if self.session is not None:
            await self.session.close()

    async def _get_session(self) -> aiohttp.ClientSession:
        if self.session is None:
            self.session = aiohttp.ClientSession()
        return self.session

    async def _wrap_response(self, response: aiohttp.ClientResponse, url: str, **kwargs: Union[int, Optional[str]]) -> Dict[str, Any]:
        json_response: Dict[str, Any] = {}
        try:
            json_response = await response.json()
            if not isinstance(json_response, dict):
                json_response = {'data': json_response}
        except (json.decoder.JSONDecodeError, simplejson.JSONDecodeError):
            json_response = {'error': await response.text()}
        if response.status >= 400:
            raise APIException(response.status, json_response, **kwargs)
        return utils.add_jikan_metadata(response, json_response, url)

    async def _request(self, url: str, **kwargs: Union[int, Optional[str]]) -> Dict[str, Any]:
        session = await self._get_session()
        response = await session.get(url)
        return await self._wrap_response(response, url, **kwargs)

    async def _get(self, endpoint: str, id: int, extension: Optional[str], page: Optional[int]=None) -> Dict[str, Any]:
        url = utils.get_main_url(self.base, endpoint, id, extension, page)
        return await self._request(url, id=id, endpoint=endpoint)

    async def _get_creator(self, creator_type: str, creator_id: int, page: Optional[int]=None) -> Dict[str, Any]:
        url = utils.get_creator_url(self.base, creator_type, creator_id, page)
        return await self._request(url, id=creator_id, endpoint=creator_type)

    async def anime(self, id: int, extension: Optional[str]=None, page: Optional[int]=None) -> Dict[str, Any]:
        return await self._get('anime', id, extension, page)

    async def manga(self, id: int, extension: Optional[str]=None, page: Optional[int]=None) -> Dict[str, Any]:
        return await self._get('manga', id, extension, page)

    async def search(self, search_type: str, query: str, page: Optional[int]=None, parameters: Optional[Mapping[str, Optional[Union[int, str, float]]]]=None) -> Dict[str, Any]:
        url = utils.get_search_url(self.base, search_type, query, page, parameters)
        kwargs = {'search type': search_type, 'query': query}
        return await self._request(url, **kwargs)

    async def season(self, year: Optional[int]=None, season: Optional[str]=None) -> Dict[str, Any]:
        url = utils.get_season_url(self.base, year, season)
        return await self._request(url, year=year, season=season)

    async def producer(self, producer_id: int, page: Optional[int]=None) -> Dict[str, Any]:
        return await self._get_creator('producer', producer_id, page)
