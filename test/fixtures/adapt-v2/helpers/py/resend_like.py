# Trimmed from resend 2.51.0 (MIT): classmethods that build a typed Request with verb= and a path builder.
from typing import Any, Dict, Optional, cast

from resend import request
from resend.pagination_helper import PaginationHelper


class Emails:
    @classmethod
    def send(cls, params, options=None):
        path = "/emails"
        resp = request.Request[Dict[str, Any]](
            path=path,
            params=cast(Dict[Any, Any], params),
            verb="post",
            options=cast(Dict[Any, Any], options),
        ).perform_with_content()
        return resp

    @classmethod
    def get(cls, email_id: str):
        path = f"/emails/{email_id}"
        return request.Request[Dict[str, Any]](path=path, params={}, verb="get").perform_with_content()

    @classmethod
    def list(cls, params: Optional[Dict[str, Any]] = None):
        base_path = "/emails"
        query_params = cast(Dict[Any, Any], params) if params else None
        path = PaginationHelper.build_paginated_path(base_path, query_params)
        return request.Request[Dict[str, Any]](path=path, params={}, verb="get").perform_with_content()
