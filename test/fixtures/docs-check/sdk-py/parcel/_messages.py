from typing import List, Literal, Optional

from typing_extensions import NotRequired, TypedDict


class Message(TypedDict):
    id: str
    to: str
    subject: NotRequired[str]
    status: Literal["queued", "sent", "failed"]
    created_at: NotRequired[str]


class MessageList(TypedDict):
    data: List[Message]
    has_more: bool


class Messages:
    def __init__(self, client) -> None:
        self._client = client

    def send(
        self,
        *,
        to: str,
        subject: str,
        body: Optional[str] = None,
        priority: Optional[Literal["low", "normal", "high"]] = None,
    ) -> Message:
        """Send a message."""
        ...

    def list(self, *, limit: Optional[int] = None, status: Optional[Literal["queued", "sent", "failed"]] = None) -> MessageList:
        ...

    def get(self, message_id: str) -> Message:
        ...

    def cancel(self, message_id: str) -> Message:
        ...
