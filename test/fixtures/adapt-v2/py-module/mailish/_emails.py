from typing import Any, Dict, cast

from mailish import request


class Emails:
    @classmethod
    def send(cls, params):
        path = "/emails"
        return request.Request[Dict[str, Any]](path=path, params=cast(Dict[Any, Any], params), verb="post").perform()

    @classmethod
    def get(cls, email_id: str):
        path = f"/emails/{email_id}"
        return request.Request[Dict[str, Any]](path=path, params={}, verb="get").perform()

    @classmethod
    def update(cls, params):
        path = f"/emails/{params['id']}"
        return request.Request[Dict[str, Any]](path=path, params=cast(Dict[Any, Any], params), verb="patch").perform()
