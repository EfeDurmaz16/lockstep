# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/_api_requestor.py lines 113-124 and 248-262 (the body is cut after its first call).
class _APIRequestor(object):
    _instance: ClassVar["_APIRequestor|None"] = None

    def __init__(
        self,
        options: Optional[RequestorOptions] = None,
        client: Optional[HTTPClient] = None,
    ):
        if options is None:
            options = RequestorOptions()
        self._options = options
        self._client = client

    def request(
        self,
        method: str,
        url: str,
        params: Optional[Mapping[str, Any]] = None,
        options: Optional[RequestOptions] = None,
        *,
        base_address: BaseAddress,
        usage: Optional[List[str]] = None,
    ) -> "StripeObject":
        api_mode = get_api_mode(url)
        requestor = self._new_requestor_with_options(options)
        rbody, rcode, rheaders = requestor.request_raw(
            method.lower(),
            url,
        )
