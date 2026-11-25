import type { KitConstants } from "./descriptor.ts";

// REPO FIXTURE. Every kit gets its own generated copy of this module (sdk/core/constants.ts), written from
// the client model and runtime/contract.json. These values are Harbor-like (examples/harbor/openapi.yaml)
// so the runtime type-checks and its tests run here. The contract block is runtime/contract.json with
// <slug> filled in; a kit gets the same block from kitConstants.

export const CONSTANTS: KitConstants = {
  product: "Harbor",
  slug: "harbor",
  version: "0.1.0",
  runtimeVersion: "1.0.0",
  baseUrl: "http://127.0.0.1:8788",
  baseUrlEnv: "HARBOR_BASE_URL",
  credentialEnv: "HARBOR_API_KEY",
  extraCredentialEnv: {},
  logEnv: "HARBOR_LOG",
  userAgent: "harbor-ts/0.1.0",
  platformHeaderPrefix: "x-harbor-client-",
  requestIdHeaders: ["x-request-id", "request-id", "x-amzn-requestid", "x-github-request-id", "cf-ray", "x-amz-request-id"],
  authSchemes: [{ id: "bearer", placement: "bearer", env: "HARBOR_API_KEY" }],
  defaultAuth: [["bearer"]],
  authRequired: false,
  streamDialect: {"sentinel":"[DONE]","skipEvents":["ping"],"errorEvent":"error","errorCodePath":["error","type"],"errorMessagePath":["error","message"]},
  contract: {
    "schema": "lockstep.runtime-contract/v1",
    "retry": {
      "maxRetries": 2,
      "initialDelayMs": 500,
      "maxDelayMs": 8000,
      "jitter": 0.25,
      "statuses": [
        408,
        409,
        429
      ],
      "minServerStatus": 500,
      "retryAfterCapMs": 60000,
      "headers": {
        "retryAfter": "retry-after",
        "retryAfterMs": "retry-after-ms",
        "shouldRetry": "x-should-retry"
      },
      "attemptHeader": "x-retry-count",
      "maxTotalDelayMs": 120000,
      "budget": {
        "windowMs": 10000,
        "maxRetries": 20
      }
    },
    "timeouts": {
      "requestMs": 60000
    },
    "idempotency": {
      "keyPrefix": "harbor-retry-",
      "unsafeMethods": [
        "POST",
        "PATCH"
      ]
    },
    "requestIdHeaders": [
      "x-request-id",
      "request-id",
      "x-amzn-requestid",
      "x-github-request-id",
      "cf-ray",
      "x-amz-request-id"
    ],
    "platform": {
      "suffixes": {
        "lang": "lang",
        "packageVersion": "package-version",
        "os": "os",
        "arch": "arch",
        "runtime": "runtime",
        "runtimeVersion": "runtime-version"
      }
    },
    "env": {
      "logSuffix": "_LOG"
    },
    "deprecation": {
      "headers": [
        "deprecation",
        "sunset"
      ]
    },
    "redact": {
      "headers": [
        "authorization",
        "proxy-authorization",
        "cookie",
        "set-cookie",
        "x-api-key",
        "api-key"
      ],
      "queryNamePattern": "^(api[-_]?key|access[-_]?token|token|key|secret|password|signature|sig|client[-_]?secret)$",
      "bodyKeyPattern": "^(password|secret|token|access[-_]?token|refresh[-_]?token|api[-_]?key|private[-_]?key|client[-_]?secret)$"
    },
    "streamDialects": {
      "default": {
        "sentinel": "[DONE]",
        "skipEvents": [
          "ping"
        ],
        "errorEvent": "error",
        "errorCodePath": [
          "error",
          "type"
        ],
        "errorMessagePath": [
          "error",
          "message"
        ]
      },
      "openai": {
        "sentinel": "[DONE]",
        "skipEvents": [],
        "errorEvent": "error",
        "errorCodePath": [
          "error",
          "code"
        ],
        "errorMessagePath": [
          "error",
          "message"
        ]
      },
      "anthropic": {
        "skipEvents": [
          "ping"
        ],
        "errorEvent": "error",
        "errorCodePath": [
          "error",
          "type"
        ],
        "errorMessagePath": [
          "error",
          "message"
        ]
      }
    },
    "errors": {
      "byStatus": {
        "400": "bad-request",
        "401": "authentication",
        "403": "permission-denied",
        "404": "not-found",
        "409": "conflict",
        "422": "unprocessable",
        "429": "rate-limit"
      },
      "names": {
        "bad-request": {
          "ts": "BadRequestError",
          "python": "BadRequestError",
          "go": "IsBadRequest"
        },
        "authentication": {
          "ts": "AuthenticationError",
          "python": "AuthenticationError",
          "go": "IsUnauthorized"
        },
        "permission-denied": {
          "ts": "ForbiddenError",
          "python": "ForbiddenError",
          "go": "IsForbidden"
        },
        "not-found": {
          "ts": "NotFoundError",
          "python": "NotFoundError",
          "go": "IsNotFound"
        },
        "conflict": {
          "ts": "ConflictError",
          "python": "ConflictError",
          "go": "IsConflict"
        },
        "unprocessable": {
          "ts": "UnprocessableEntityError",
          "python": "UnprocessableEntityError",
          "go": "IsUnprocessable"
        },
        "rate-limit": {
          "ts": "RateLimitError",
          "python": "RateLimitError",
          "go": "IsRateLimited"
        },
        "server": {
          "ts": "InternalServerError",
          "python": "InternalServerError",
          "go": "IsServerError"
        },
        "api": {
          "ts": "ApiError",
          "python": "ApiError",
          "go": "IsAPIError"
        },
        "connection": {
          "ts": "ApiConnectionError",
          "python": "ApiConnectionError",
          "go": "IsConnectionError"
        },
        "timeout": {
          "ts": "TimeoutError",
          "python": "ApiTimeoutError",
          "go": "IsTimeout"
        },
        "aborted": {
          "ts": "RequestAbortedError",
          "python": "RequestAbortedError",
          "go": "IsAborted"
        },
        "redirect-refused": {
          "ts": "RedirectRefusedError",
          "python": "RedirectRefusedError",
          "go": "IsRedirectRefused"
        },
        "missing-credential": {
          "ts": "MissingCredentialError",
          "python": "MissingCredentialError",
          "go": "IsMissingCredential"
        },
        "decode": {
          "ts": "ResponseDecodeError",
          "python": "ResponseDecodeError",
          "go": "IsDecodeError"
        },
        "validation": {
          "ts": "ValidationError",
          "python": "ValidationError",
          "go": "IsValidationError"
        },
        "stream": {
          "ts": "StreamError",
          "python": "StreamError",
          "go": "IsStreamError"
        }
      }
    },
    "webhooks": {
      "toleranceS": 300
    }
  },
};
