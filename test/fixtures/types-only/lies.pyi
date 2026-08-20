from typing import Literal, TypedDict

class ActionSearchSource(TypedDict):
    type: Literal["url"]
    url: str
    name: str

class Discount(TypedDict):
    id: str
