# Excerpt of resend/resend-python@11cb1ee50a26301182b752f10a88ce029a4e42e8 (MIT License, Copyright (c) 2022 Derich Pacheco),
# resend/emails/_emails.py lines 1-12, 217-232, 314-316, 402-449 and 498-503, 523-524; docstrings and bodies cut. "Mail = Email" is written for this test.
from typing import Any, Dict, List, Optional, Union, cast

from typing_extensions import NotRequired, TypedDict

from resend import request
from resend._base_response import BaseResponse
from resend.emails._email import Email

_SendParamsFrom = TypedDict(
    "_SendParamsFrom",
    {
        "from": NotRequired[str],
    },
)


class _SendParamsDefault(_SendParamsFrom):
    to: Union[str, List[str]]
    subject: NotRequired[str]


class Emails:
    Mail = Email

    class SendParams(_SendParamsDefault):
        """SendParams is the class that wraps the parameters for the send method."""

    class SendOptions(TypedDict):
        idempotency_key: NotRequired[str]

    class SendResponse(BaseResponse):
        id: str

    @classmethod
    def send(
        cls, params: SendParams, options: Optional[SendOptions] = None
    ) -> SendResponse:
        path = "/emails"
        return request.Request[Emails.SendResponse](path=path, params=cast(Dict[Any, Any], params), verb="post").perform_with_content()

    @classmethod
    def get(cls, email_id: str) -> Email:
        ...
