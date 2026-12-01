# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/_http_client.py lines 1425-1436.
class AIOHTTPClient(HTTPClient):
    name = "aiohttp"

    def __init__(
        self,
        timeout: Optional[Union[float, "AIOHTTPTimeout"]] = 80,
        _lib=None,  # used for internal unit testing
        session=None,
        connector=None,
        **kwargs,
    ):
        super(AIOHTTPClient, self).__init__(**kwargs)
