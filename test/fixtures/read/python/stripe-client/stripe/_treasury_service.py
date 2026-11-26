# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/_treasury_service.py lines 3-7, 13-15, 29 and 42-45 (the table closed here with "}"),
# 73, 77 and 85-102.
from stripe._stripe_service import StripeService
from importlib import import_module
from typing_extensions import TYPE_CHECKING

if TYPE_CHECKING:
    from stripe.treasury._inbound_transfer_service import (
        InboundTransferService,
    )

_subservices = {
    "inbound_transfers": [
        "stripe.treasury._inbound_transfer_service",
        "InboundTransferService",
    ],
}


class TreasuryService(StripeService):
    inbound_transfers: "InboundTransferService"

    def __init__(self, requestor):
        super().__init__(requestor)

    def __getattr__(self, name):
        try:
            import_from, service = _subservices[name]
            service_class = getattr(
                import_module(import_from),
                service,
            )
            setattr(
                self,
                name,
                service_class(self._requestor),
            )
            return getattr(self, name)
        except KeyError:
            raise AttributeError()
