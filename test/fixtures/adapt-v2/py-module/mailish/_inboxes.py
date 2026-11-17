from typing import Any, Dict

from mailish import request
from mailish._query import inbox_path


class InboxThreadEmails:
    @classmethod
    def list(cls, inbox_id: str, thread_id: str):
        # The inbox prefix comes from a helper in another file.
        path = f"{inbox_path(inbox_id)}/threads/{thread_id}/emails"
        return request.Request[Dict[str, Any]](path=path, params={}, verb="get").perform()


class InboxThreads:
    # Same short name as the top-level Emails resource, inherited methods only.
    class Emails(InboxThreadEmails):
        pass
