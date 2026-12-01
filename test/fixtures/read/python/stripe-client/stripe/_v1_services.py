# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/_v1_services.py lines 3-7, 26 and 92 (under TYPE_CHECKING), 95, 135, 234 (the table closed here
# with "}"), 242, 261, 315 and 318-335.
from stripe._stripe_service import StripeService
from importlib import import_module
from typing_extensions import TYPE_CHECKING

if TYPE_CHECKING:
    from stripe._customer_service import CustomerService
    from stripe._treasury_service import TreasuryService

_subservices = {
    "customers": ["stripe._customer_service", "CustomerService"],
    "treasury": ["stripe._treasury_service", "TreasuryService"],
}


class V1Services(StripeService):
    customers: "CustomerService"
    treasury: "TreasuryService"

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
