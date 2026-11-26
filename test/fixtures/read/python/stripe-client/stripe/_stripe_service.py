# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/_stripe_service.py lines 1-3 and 30-55.
from stripe._api_requestor import (
    _APIRequestor,
)


class StripeService(object):
    _requestor: _APIRequestor

    def __init__(self, requestor):
        self._requestor = requestor

    def _request(
        self,
        method: str,
        url: str,
        params: Optional[Mapping[str, Any]] = None,
        options: Optional[RequestOptions] = None,
        *,
        base_address: BaseAddress,
        _param_encodings: Optional[Dict[str, _SchemaNode]] = None,
    ) -> StripeObject:
        if _param_encodings:
            params = _coerce_v2_params(params, _param_encodings)
        return self._requestor.request(
            method,
            url,
            params,
            options,
            base_address=base_address,
            usage=["stripe_client"],
        )
