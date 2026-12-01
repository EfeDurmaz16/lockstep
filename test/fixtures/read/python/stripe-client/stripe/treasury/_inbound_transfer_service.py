# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/treasury/_inbound_transfer_service.py lines 3-5, 26 and 149-170.
from stripe._stripe_service import StripeService
from stripe._util import sanitize_id
from typing import Optional, cast


class InboundTransferService(StripeService):
    def cancel(
        self,
        inbound_transfer: str,
        /,
        params: Optional["InboundTransferCancelParams"] = None,
        options: Optional["RequestOptions"] = None,
    ) -> "InboundTransfer":
        """
        Cancels an InboundTransfer.
        """
        return cast(
            "InboundTransfer",
            self._request(
                "post",
                "/v1/treasury/inbound_transfers/{inbound_transfer}/cancel".format(
                    inbound_transfer=sanitize_id(inbound_transfer),
                ),
                base_address="api",
                params=params,
                options=options,
            ),
        )
