# Excerpt of stripe/stripe-python@a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (MIT License, Copyright (c) 2010-2018 Stripe),
# stripe/_apps_service.py lines 1-37.
from stripe._stripe_service import StripeService
from importlib import import_module
from typing_extensions import TYPE_CHECKING

if TYPE_CHECKING:
    from stripe.apps._install_service import InstallService

_subservices = {
    "installs": ["stripe.apps._install_service", "InstallService"],
}


class AppsService(StripeService):
    installs: "InstallService"

    def __init__(self, requestor):
        super().__init__(requestor)

    def __getattr__(self, name):
        try:
            import_from, service = _subservices[name]
            service_class = getattr(import_module(import_from), service)
            setattr(self, name, service_class(self._requestor))
            return getattr(self, name)
        except KeyError:
            raise AttributeError()
