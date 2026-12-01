# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896, MIT license.
# stripe/__init__.py lines 1-2, 115-117, 508, 580-581, 584, 945, 951 and 952-966.
from typing_extensions import TYPE_CHECKING, Literal
from typing import Optional
from importlib import import_module

if TYPE_CHECKING:
    from stripe._stripe_client import StripeClient as StripeClient

# name -> (import_target, is_submodule)
_import_map = {
    "billing": ("stripe.billing", True),
    "V2Services": ("stripe._v2_services", False),
}
if not TYPE_CHECKING:

    def __getattr__(name):
        try:
            target, is_submodule = _import_map[name]
            module = import_module(target)
            if is_submodule:
                return module

            return getattr(
                module,
                name,
            )
        except KeyError:
            raise AttributeError()
