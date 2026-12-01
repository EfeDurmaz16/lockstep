# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/emails/_emails.py lines 1, 5, 314, 543-544 and 555-561 (the docstring is cut).
from typing import Any, Dict, List, Optional, Union, cast
from resend import request

class Emails:
    @classmethod
    def cancel(cls, email_id: str) -> CancelScheduledEmailResponse:
        path = f"/emails/{email_id}/cancel"
        resp = request.Request[_CancelScheduledEmailResponse](
            path=path,
            params={},
            verb="post",
        ).perform_with_content()
        return resp
