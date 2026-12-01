# Excerpt of resend/resend-python at 11cb1ee50a26301182b752f10a88ce029a4e42e8 (2.54.0), MIT license.
# resend/contacts/_contacts.py lines 1, 6, 8, 43, 286-292 and 311-323.
from typing import Any, Dict, List, Literal, Optional, cast

from resend import request
from resend.pagination_helper import PaginationHelper


class Contacts:
    @classmethod
    def list(
        cls,
        audience_id: Optional[str] = None,
        params: Optional[ListParams] = None,
        segment_id: Optional[str] = None,
    ) -> ListResponse:
        if segment_id:
            base_path = f"/segments/{segment_id}/contacts"
        elif audience_id:
            base_path = f"/audiences/{audience_id}/contacts"
        else:
            base_path = "/contacts"

        query_params = cast(Dict[Any, Any], params) if params else None
        path = PaginationHelper.build_paginated_path(base_path, query_params)
        resp = request.Request[Contacts.ListResponse](
            path=path, params={}, verb="get"
        ).perform_with_content()
        return resp
