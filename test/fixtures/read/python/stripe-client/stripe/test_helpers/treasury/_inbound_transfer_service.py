# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/test_helpers/treasury/_inbound_transfer_service.py lines 3-5 and 22-45: a second service class
# of the same name, which a two-segment module match (treasury._inbound_transfer_service) confused.
from stripe._stripe_service import StripeService
from stripe._util import sanitize_id
from typing import Optional, cast


class InboundTransferService(StripeService):
    def fail(
        self,
        id: str,
        /,
        params: Optional["InboundTransferFailParams"] = None,
        options: Optional["RequestOptions"] = None,
    ) -> "InboundTransfer":
        """
        Transitions a test mode created InboundTransfer to the failed status. The InboundTransfer must already be in the processing state.
        """
        return cast(
            "InboundTransfer",
            self._request(
                "post",
                "/v1/test_helpers/treasury/inbound_transfers/{id}/fail".format(
                    id=sanitize_id(id),
                ),
                base_address="api",
                params=params,
                options=options,
            ),
        )
