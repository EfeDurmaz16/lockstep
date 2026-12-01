# Excerpt of resend/resend-python, PyPI resend 2.51.0 (sdist sha256 16d99d2ae96e7e405dde35779eab2c1e22e94d542c8aecd95442cdc295e98116), MIT license.
# resend/pagination_helper.py lines 1-9 and 20-34 (the docstring is cut).
from typing import Any, Dict, Optional
from urllib.parse import urlencode


class PaginationHelper:
    """Helper class for building paginated URLs with query parameters."""

    @staticmethod
    def build_paginated_path(path: str, params: Optional[Dict[str, Any]] = None) -> str:
        if not params:
            return path

        # Filter out None values
        query_params = {k: v for k, v in params.items() if v is not None}

        if not query_params:
            return path

        # Build the query string
        query_string = urlencode(query_params)

        # Append to path with proper separator
        separator = "&" if "?" in path else "?"
        return f"{path}{separator}{query_string}"
