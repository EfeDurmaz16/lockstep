"""REPO FIXTURE of the generated constants module: the KitConstants Lockstep renders for the Harbor example.

A kit gets its own copy of this file, written by Lockstep from the kit's model. It is the only generated
file under `_runtime/`; every other runtime file is vendored byte for byte. tests/test_constants_fixture.py
checks that this value equals what Lockstep renders for examples/harbor.
"""

from __future__ import annotations

from ._descriptor import kit_constants

CONSTANTS_DATA = {
    "authRequired": False,
    "authSchemes": [
        {
            "env": "HARBOR_API_KEY",
            "id": "bearer",
            "placement": "bearer",
        },
    ],
    "baseUrl": "http://127.0.0.1:8788",
    "baseUrlEnv": "HARBOR_BASE_URL",
    "contract": {
        "deprecation": {
            "headers": ["deprecation", "sunset"],
        },
        "env": {
            "logSuffix": "_LOG",
        },
        "errors": {
            "byStatus": {
                "400": "bad-request",
                "401": "authentication",
                "403": "permission-denied",
                "404": "not-found",
                "409": "conflict",
                "422": "unprocessable",
                "429": "rate-limit",
            },
            "names": {
                "aborted": {
                    "go": "IsAborted",
                    "python": "RequestAbortedError",
                    "ts": "RequestAbortedError",
                },
                "api": {
                    "go": "IsAPIError",
                    "python": "ApiError",
                    "ts": "ApiError",
                },
                "authentication": {
                    "go": "IsUnauthorized",
                    "python": "AuthenticationError",
                    "ts": "AuthenticationError",
                },
                "bad-request": {
                    "go": "IsBadRequest",
                    "python": "BadRequestError",
                    "ts": "BadRequestError",
                },
                "conflict": {
                    "go": "IsConflict",
                    "python": "ConflictError",
                    "ts": "ConflictError",
                },
                "connection": {
                    "go": "IsConnectionError",
                    "python": "ApiConnectionError",
                    "ts": "ApiConnectionError",
                },
                "decode": {
                    "go": "IsDecodeError",
                    "python": "ResponseDecodeError",
                    "ts": "ResponseDecodeError",
                },
                "missing-credential": {
                    "go": "IsMissingCredential",
                    "python": "MissingCredentialError",
                    "ts": "MissingCredentialError",
                },
                "not-found": {
                    "go": "IsNotFound",
                    "python": "NotFoundError",
                    "ts": "NotFoundError",
                },
                "permission-denied": {
                    "go": "IsForbidden",
                    "python": "ForbiddenError",
                    "ts": "ForbiddenError",
                },
                "rate-limit": {
                    "go": "IsRateLimited",
                    "python": "RateLimitError",
                    "ts": "RateLimitError",
                },
                "redirect-refused": {
                    "go": "IsRedirectRefused",
                    "python": "RedirectRefusedError",
                    "ts": "RedirectRefusedError",
                },
                "server": {
                    "go": "IsServerError",
                    "python": "InternalServerError",
                    "ts": "InternalServerError",
                },
                "stream": {
                    "go": "IsStreamError",
                    "python": "StreamError",
                    "ts": "StreamError",
                },
                "timeout": {
                    "go": "IsTimeout",
                    "python": "ApiTimeoutError",
                    "ts": "TimeoutError",
                },
                "unprocessable": {
                    "go": "IsUnprocessable",
                    "python": "UnprocessableEntityError",
                    "ts": "UnprocessableEntityError",
                },
                "validation": {
                    "go": "IsValidationError",
                    "python": "ValidationError",
                    "ts": "ValidationError",
                },
            },
        },
        "idempotency": {
            "keyPrefix": "harbor-retry-",
            "unsafeMethods": ["POST", "PATCH"],
        },
        "platform": {
            "suffixes": {
                "arch": "arch",
                "lang": "lang",
                "os": "os",
                "packageVersion": "package-version",
                "runtime": "runtime",
                "runtimeVersion": "runtime-version",
            },
        },
        "redact": {
            "bodyKeyPattern": "^(password|secret|token|access[-_]?token|refresh[-_]?token|api[-_]?key|private[-_]?key|client[-_]?secret)$",
            "headers": ["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key"],
            "queryNamePattern": "^(api[-_]?key|access[-_]?token|token|key|secret|password|signature|sig|client[-_]?secret)$",
        },
        "requestIdHeaders": [
            "x-request-id",
            "request-id",
            "x-amzn-requestid",
            "x-github-request-id",
            "cf-ray",
            "x-amz-request-id",
        ],
        "retry": {
            "attemptHeader": "x-retry-count",
            "budget": {
                "maxRetries": 20,
                "windowMs": 10000,
            },
            "headers": {
                "retryAfter": "retry-after",
                "retryAfterMs": "retry-after-ms",
                "shouldRetry": "x-should-retry",
            },
            "initialDelayMs": 500,
            "jitter": 0.25,
            "maxDelayMs": 8000,
            "maxRetries": 2,
            "maxTotalDelayMs": 120000,
            "minServerStatus": 500,
            "retryAfterCapMs": 60000,
            "statuses": [408, 409, 429],
        },
        "schema": "lockstep.runtime-contract/v1",
        "streamDialects": {
            "anthropic": {
                "errorCodePath": ["error", "type"],
                "errorEvent": "error",
                "errorMessagePath": ["error", "message"],
                "skipEvents": ["ping"],
            },
            "default": {
                "errorCodePath": ["error", "type"],
                "errorEvent": "error",
                "errorMessagePath": ["error", "message"],
                "sentinel": "[DONE]",
                "skipEvents": ["ping"],
            },
            "openai": {
                "errorCodePath": ["error", "code"],
                "errorEvent": "error",
                "errorMessagePath": ["error", "message"],
                "sentinel": "[DONE]",
                "skipEvents": [],
            },
        },
        "timeouts": {
            "requestMs": 60000,
        },
        "webhooks": {
            "toleranceS": 300,
        },
    },
    "credentialEnv": "HARBOR_API_KEY",
    "defaultAuth": [["bearer"]],
    "extraCredentialEnv": {},
    "logEnv": "HARBOR_LOG",
    "platformHeaderPrefix": "x-harbor-client-",
    "product": "Harbor",
    "requestIdHeaders": [
        "x-request-id",
        "request-id",
        "x-amzn-requestid",
        "x-github-request-id",
        "cf-ray",
        "x-amz-request-id",
    ],
    "runtimeVersion": "1.0.0",
    "slug": "harbor",
    "streamDialect": {
        "errorCodePath": ["error", "type"],
        "errorEvent": "error",
        "errorMessagePath": ["error", "message"],
        "sentinel": "[DONE]",
        "skipEvents": ["ping"],
    },
    "userAgent": "harbor-python/0.1.0",
    "version": "0.1.0",
}

CONSTANTS = kit_constants(CONSTANTS_DATA)
