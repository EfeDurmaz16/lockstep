/**
 * The kit runtime core (design-pr7 3, 4.4, 4.5): what the CLI and MCP fronts share. A front builds a TableSource, an
 * SdkBridge (createTsBridge), a ResolvedTarget, a Consent and a Deadline, and calls invoke(). It never calls the
 * bridge itself.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
export * from "./row.js";
export type * from "./sdk-bridge.js";
export type * from "./result.js";
export { canonicalJson, describeUse, isPlainObject, kindOf, refsOfShape, refsOfUse, resolveUse, rowRefs, typeLookup, validateValue } from "./shapes.js";
export type { Direction, Resolved, TypeLookup, ValidateOptions, Violation } from "./shapes.js";
export { coerceText } from "./coerce.js";
export type { Coerced } from "./coerce.js";
export { inputLabel, stripUndocumented, typesOf, validateInput, validateOutput } from "./validate.js";
export type { RawArgs, Surface } from "./validate.js";
export { schemaWriter, toJsonSchema, JSON_SCHEMA_DIALECT } from "./json-schema.js";
export type { JsonSchema, SchemaCut, SchemaOptions } from "./json-schema.js";
export { configDirOf, DEFAULT_PROFILE, originOf, readProfiles, redact, removeProfile, resolveTarget, writeProfile } from "./credentials.js";
export type { CredentialSource, ResolvedTarget, StoredProfile, TargetInputs } from "./credentials.js";
export { argsDigest, consentLevel, gate, isGated, typedExpectation } from "./safety.js";
export type { ApprovalRequest, Consent, Decision } from "./safety.js";
export { createDeadline, deadlineReasonOf } from "./deadline.js";
export type { Deadline, DeadlineReason } from "./deadline.js";
export { collect, decodePageToken, DEFAULT_LIMIT, DEFAULT_MAX_ALL, encodePageToken, filtersHash } from "./paging.js";
export type { Collected, CollectDeps, CollectOutcome, PageTokenV1, PagingRequest } from "./paging.js";
export { FailureError, failureFor, fillFrom, isUnsafe, makeFailure, nextSteps, reasonForStatus, STATUS_REASON } from "./errors.js";
export { MODEL_MAX_CHARS, REPLACEMENT, untrusted, untrustedDeep } from "./sanitize.js";
export type { UntrustedOptions, UntrustedTarget } from "./sanitize.js";
export { editDistance } from "./suggest.js";
export { PROCESS_WARNINGS, WarningLog, warningsFor } from "./warnings.js";
export type { WarningFacts } from "./warnings.js";
export { credentialFor, DEFAULT_MAX_RETRIES, invoke } from "./invoke.js";
export type { InvokeContext } from "./invoke.js";
export { createTsBridge, toCallInput } from "./ts-bridge.js";
export type { TsBridgeOptions, TsClientLike } from "./ts-bridge.js";
