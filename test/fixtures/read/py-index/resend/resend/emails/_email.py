# Excerpt of resend/resend-python@11cb1ee50a26301182b752f10a88ce029a4e42e8 (MIT License, Copyright (c) 2022 Derich Pacheco),
# resend/emails/_email.py lines 1-22, docstrings cut.
from typing import List, Union

from typing_extensions import TypedDict

# Uses functional typed dict syntax here in order to support "from" reserved keyword
_FromParam = TypedDict(
    "_FromParam",
    {
        "from": str,
    },
)


class _EmailDefaultAttrs(_FromParam):
    id: str
    to: Union[List[str], str]
    subject: str


class Email(_EmailDefaultAttrs):
    pass
