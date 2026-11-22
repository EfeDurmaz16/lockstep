# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/contacts/_contacts.py lines 1-13, 43 and 286-292 plus 311-323, then 249-250 and 264-285 (docstrings and comments are cut).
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

    @classmethod
    def update(cls, params: UpdateParams) -> UpdateContactResponse:
        if params.get("id") is None and params.get("email") is None:
            raise ValueError("id or email must be provided")

        contact_identifier = (
            params.get("email") if params.get("email") is not None else params.get("id")
        )
        encoded_contact_identifier = quote(cast(str, contact_identifier), safe="")
        audience_id = params.get("audience_id")

        if audience_id:
            path = f"/audiences/{audience_id}/contacts/{encoded_contact_identifier}"
        else:
            path = f"/contacts/{encoded_contact_identifier}"

        resp = request.Request[Contacts.UpdateContactResponse](
            path=path, params=cast(Dict[Any, Any], params), verb="patch"
        ).perform_with_content()
        return resp
