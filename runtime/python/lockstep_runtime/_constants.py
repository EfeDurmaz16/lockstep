"""REPO FIXTURE of the generated constants module, with Harbor-like values.

A kit gets its own copy of this file, written by Lockstep from the kit's model. It is the
only generated file under `_runtime/`; every other runtime file is vendored byte for byte.
"""

from __future__ import annotations

from ._descriptor import AuthScheme, KitConstants, RetryContract, RuntimeContract

CONSTANTS = KitConstants(
    product="Harbor",
    slug="harbor",
    distribution="harbor",
    version="0.1.0",
    runtime_version="1.0.0",
    base_url="http://127.0.0.1:8788",
    base_url_env="HARBOR_BASE_URL",
    credential_env="HARBOR_API_KEY",
    log_env="HARBOR_LOG",
    user_agent="Harbor/Python 0.1.0",
    request_id_headers=("x-request-id",),
    auth_schemes={
        "bearer": AuthScheme(kind="bearer", location="header", name="Authorization", scheme="bearer"),
    },
    auth_fallback="bearer",
    graphql_documents={},
    contract=RuntimeContract(
        retry=RetryContract(
            max_retries=2,
            initial_delay_ms=1000.0,
            max_delay_ms=8000.0,
            jitter=0.2,
            statuses=(408, 409, 429),
            min_server_status=500,
            retry_after_cap_ms=60000.0,
            retry_after_header="retry-after",
            retry_after_ms_header="retry-after-ms",
            should_retry_header="x-should-retry",
        ),
        request_timeout_ms=80000.0,
        idempotency_header="idempotency-key",
        safe_methods=("GET", "QUERY"),
    ),
)
