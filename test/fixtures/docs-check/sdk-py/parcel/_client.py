from typing import Optional

from ._messages import Messages


class Parcel:
    """Parcel API client."""

    def __init__(self, api_key: Optional[str] = None, base_url: str = "https://api.parcel.test/v1") -> None:
        self.api_key = api_key
        self.base_url = base_url
        self.messages: Messages = Messages(self)
