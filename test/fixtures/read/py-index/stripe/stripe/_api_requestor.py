# Excerpt of stripe/stripe-python@a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (MIT License, Copyright (c) 2010-2018 Stripe),
# stripe/_api_requestor.py lines 231-235 and 607-608, inside a trimmed class; bodies cut.
from typing import Mapping

from typing_extensions import Unpack


class _APIRequestor(object):
    @staticmethod
    def _global_with_options(**params: Unpack["RequestOptions"]) -> "_APIRequestor":
        ...

    @staticmethod
    def _detect_ai_agent(environ: Mapping[str, str]) -> str:
        ...
