# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/contacts/_contacts.py lines 1-13, 43 and 286-292 plus 311-323 (the docstring is cut).
from typing import Any, Dict, List, Literal, Optional, cast
from urllib.parse import quote

from typing_extensions import NotRequired, TypedDict

from resend import request
from resend._base_response import BaseResponse
from resend.pagination_helper import PaginationHelper

from ._contact import Contact
from ._topics import Topics
from .imports._contact_imports import ContactImports
from .segments._contact_segments import ContactSegments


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
