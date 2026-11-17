# Trimmed from jikanpy 4.3.2 (MIT, see ../LICENSE) for lockstep adapt tests: docstrings and most
# endpoints removed, code otherwise as published.
import json
from typing import Optional, Dict, Mapping, Union, Any
import requests
import simplejson
from jikanpy import utils
from jikanpy.exceptions import APIException, DeprecatedEndpoint

class Jikan:

    def __init__(self, selected_base: Optional[str]=None, session: Optional[requests.Session]=None) -> None:
        self.base = utils.BASE_URL if selected_base is None else selected_base.rstrip('/ ')
        self.session = requests.Session() if session is None else session

    @staticmethod
    def _wrap_response(response: requests.Response, url: str, **kwargs: Union[int, Optional[str]]) -> Dict[str, Any]:
        json_response: Dict[str, Any] = {}
        try:
            json_response = response.json()
            if not isinstance(json_response, dict):
                json_response = {'data': json_response}
        except (json.decoder.JSONDecodeError, simplejson.JSONDecodeError):
            json_response = {'error': response.text}
        if response.status_code >= 400:
            raise APIException(response.status_code, json_response, **kwargs)
        return utils.add_jikan_metadata(response, json_response, url)

    def _request(self, url: str, **kwargs: Union[int, Optional[str]]) -> Dict[str, Any]:
        response = self.session.get(url)
        return self._wrap_response(response, url, **kwargs)

    def _get(self, endpoint: str, id: int, extension: Optional[str], page: Optional[int]=None) -> Dict[str, Any]:
        url = utils.get_main_url(self.base, endpoint, id, extension, page)
        return self._request(url, id=id, endpoint=endpoint)

    def _get_creator(self, creator_type: str, creator_id: int, page: Optional[int]=None) -> Dict[str, Any]:
        url = utils.get_creator_url(self.base, creator_type, creator_id, page)
        return self._request(url, id=creator_id, endpoint=creator_type)

    def anime(self, id: int, extension: Optional[str]=None, page: Optional[int]=None) -> Dict[str, Any]:
        return self._get('anime', id, extension, page)

    def manga(self, id: int, extension: Optional[str]=None, page: Optional[int]=None) -> Dict[str, Any]:
        return self._get('manga', id, extension, page)

    def search(self, search_type: str, query: str, page: Optional[int]=None, parameters: Optional[Mapping[str, Optional[Union[int, str, float]]]]=None) -> Dict[str, Any]:
        url = utils.get_search_url(self.base, search_type, query, page, parameters)
        kwargs = {'search type': search_type, 'query': query}
        return self._request(url, **kwargs)

    def season(self, year: Optional[int]=None, season: Optional[str]=None) -> Dict[str, Any]:
        url = utils.get_season_url(self.base, year, season)
        return self._request(url, year=year, season=season)

    def producer(self, producer_id: int, page: Optional[int]=None) -> Dict[str, Any]:
        return self._get_creator('producer', producer_id, page)
