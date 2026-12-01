# Excerpt of resend/resend-python@11cb1ee50a26301182b752f10a88ce029a4e42e8 (MIT License, Copyright (c) 2022 Derich Pacheco),
# resend/_base_response.py lines 3-16, docstring cut.
from typing import Dict

from typing_extensions import NotRequired, TypedDict


class BaseResponse(TypedDict):
    http_headers: NotRequired[Dict[str, str]]
