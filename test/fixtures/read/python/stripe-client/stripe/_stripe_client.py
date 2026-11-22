# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896, MIT license.
# stripe/_stripe_client.py lines 50-51, 148-154 (the signature, closed here with "):") and 208-225.
from stripe._v1_services import V1Services
from stripe._v2_services import V2Services


class StripeClient(object):
    def __init__(
        self,
        api_key: str,
        *,
        stripe_account: Optional[str] = None,
        stripe_context: "Optional[Union[str, StripeContext]]" = None,
    ):
        from stripe._api_requestor import _APIRequestor

        self._requestor = _APIRequestor(
            options=requestor_options,
            client=http_client,
        )

        self._options = _ClientOptions(
            client_id=client_id,
            proxy=proxy,
            verify_ssl_certs=verify_ssl_certs,
        )

        self.oauth = OAuthService(self._requestor, self._options)

        # top-level services: The beginning of the section generated from our OpenAPI spec
        self.v1 = V1Services(self._requestor)
        self.v2 = V2Services(self._requestor)
