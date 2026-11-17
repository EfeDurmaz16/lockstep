from typing import Any, Dict

from mailish import request


class Automations:
    # A nested resource class: resend.Automations.Runs.list(automation_id).
    class Runs:
        @classmethod
        def list(cls, automation_id: str):
            path = f"/automations/{automation_id}/runs"
            return request.Request[Dict[str, Any]](path=path, params={}, verb="get").perform()
