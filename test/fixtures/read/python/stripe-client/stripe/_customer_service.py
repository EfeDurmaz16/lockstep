# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896, MIT license.
# stripe/_customer_service.py lines 3-7, the class line and lines 147-168.
from stripe._stripe_service import StripeService
from stripe._util import sanitize_id
from typing import Optional, cast
from importlib import import_module
from typing_extensions import TYPE_CHECKING


class CustomerService(StripeService):
    def retrieve(
        self,
        customer: str,
        /,
        params: Optional["CustomerRetrieveParams"] = None,
        options: Optional["RequestOptions"] = None,
    ) -> "Customer":
        """
        Retrieves a Customer object.
        """
        return cast(
            "Customer",
            self._request(
                "get",
                "/v1/customers/{customer}".format(
                    customer=sanitize_id(customer),
                ),
                base_address="api",
                params=params,
                options=options,
            ),
        )
