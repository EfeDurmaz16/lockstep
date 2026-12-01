# Source: https://github.com/resend/resend-python at 11cb1ee50a26301182b752f10a88ce029a4e42e8, resend/emails/_emails.py
# Lines 314, 523-524, 535-544, 555-561 copied verbatim. License: MIT.
class Emails:
    @classmethod
    def get(cls, email_id: str) -> Email:
        path = f"/emails/{email_id}"
        resp = request.Request[Email](
            path=path,
            params={},
            verb="get",
        ).perform_with_content()
        return resp

    @classmethod
    def cancel(cls, email_id: str) -> CancelScheduledEmailResponse:
        path = f"/emails/{email_id}/cancel"
        resp = request.Request[_CancelScheduledEmailResponse](
            path=path,
            params={},
            verb="post",
        ).perform_with_content()
        return resp
