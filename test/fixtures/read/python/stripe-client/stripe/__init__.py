# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/__init__.py line 48 with line 350 (closed here with ")"), and line 508 (unindented here):
# the package exports a transport class before its client.
from stripe._http_client import (
        AIOHTTPClient as AIOHTTPClient,
)
from stripe._stripe_client import StripeClient as StripeClient
