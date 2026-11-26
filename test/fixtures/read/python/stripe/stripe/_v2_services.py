# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896, MIT license.
# stripe/_v2_services.py lines 3, 26-27 and 33-34.
from stripe._stripe_service import StripeService


class V2Services(StripeService):
    billing: "BillingService"

    def __init__(self, requestor):
        super().__init__(requestor)
