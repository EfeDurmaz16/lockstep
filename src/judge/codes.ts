/**
 * Every finding code the check engine can raise, with the words a report prints for it.
 *
 * One row per code. `kind` is Finding.kind (stable, part of the fingerprint). `explain` says what
 * the code means, how to confirm it by hand and the usual causes. `tier` is read by the one gating
 * rule (DESIGN 4.6): an advisory code never fails a run. `fix` has one sentence per party that can
 * be blamed for the code.
 *
 * The attempts and decode judges name their codes by string and do not import this file, so the
 * LS-ATT and LS-DEC names here are the ones of DESIGN 4.5, letter for letter. Four codes are not
 * in DESIGN: LS-RES-WRITEONLY-RETURNED (the response-side twin of LS-REQ-READONLY-SENT),
 * LS-KIT-NOT-JUDGED (the code for DESIGN 4.12's "not-judged" kind) and the two LS-TYPE codes the
 * static TypeScript check (types-ts.ts) raises.
 */
import type { FindingCode, Severity } from "../findings/types.js";
import type { CodeInfo } from "./types.js";

type Tier = CodeInfo["tier"];

function row(code: FindingCode, kind: string, title: string, severity: Severity, tier: Tier, explain: string, fix: string): [string, CodeInfo] {
  return [code, { code, kind, title, explain, severity, tier, fix }];
}

const WIRE = "Confirm by hand: run the repro command, or send the repro curl and read the recorded request next to the spec pointer in the evidence.";
const RESPONSE = "Confirm by hand: send the repro curl to the same target and compare the answer with the response the spec declares at the pointer in the evidence.";

const ROWS: Array<[string, CodeInfo]> = [
  /* ------------------------------------------------------------ request */
  row(
    "LS-REQ-ROUTE", "wrong-route", "Request went to a path the spec does not declare", "high", "gating",
    `The subject sent a request whose path matches no path template of the spec, with any method. ${WIRE} Usual causes: a path segment built from the wrong field, a missing or doubled base path, an id that was not percent-encoded and split the path, a route renamed in the spec after the client was generated.`,
    "SDK, CLI, MCP or docs: build the path from the spec's template and the declared path parameters. Spec: add the route if the API really serves it.",
  ),
  row(
    "LS-REQ-METHOD", "wrong-method", "Request used a method the spec does not declare for this path", "high", "gating",
    `The path matches a declared template, but the spec declares other methods on it. ${WIRE} Usual causes: PUT sent where the spec says PATCH (or the reverse), a method changed in the spec after the client was generated.`,
    "SDK, CLI, MCP or docs: send the method the spec declares for the operation. Spec: declare the method if the API accepts it.",
  ),
  row(
    "LS-REQ-OPERATION", "wrong-operation", "Request reached another operation than the one that was called", "high", "gating",
    `The request is a valid route of the spec, but it is not the operation the call asked for. ${WIRE} Usual causes: two methods of the client bound to each other's route, a list call sent for a get, a sub-resource path with a segment dropped.`,
    "SDK, CLI, MCP or docs: bind the method, command or tool to its own operation.",
  ),
  row(
    "LS-REQ-AUTH-MISSING", "auth-missing", "Request carries no credential where the spec requires one", "high", "gating",
    `The operation declares security and the request has no credential in any place the spec names. Only presence is read, never the value. ${WIRE} Usual causes: the client was built without the token it was given, the credential is only sent on some operations, the option name the client reads differs from the one that was set.`,
    "SDK, CLI, MCP or docs: send the credential the client was configured with on every operation that declares security.",
  ),
  row(
    "LS-REQ-AUTH-PLACEMENT", "auth-placement", "Credential is sent in another place than the spec declares", "high", "gating",
    `A credential is on the request, but not where the spec's security scheme puts it: another header, the query instead of a header, or another Authorization scheme. ${WIRE} Usual causes: an API key sent as a bearer token, a header name from an older version of the spec.`,
    "SDK, CLI, MCP or docs: put the credential where the security scheme says. Spec: correct the scheme if the API reads the credential where the client sends it.",
  ),
  row(
    "LS-REQ-HEADER-MISSING", "header-missing", "Required request header is not sent", "medium", "gating",
    `The spec declares a required header or cookie parameter for the operation, or the case requires a header, and the request does not carry it. ${WIRE} Usual causes: the client has no argument for the header, or accepts it and never writes it.`,
    "SDK, CLI, MCP or docs: send the header from the value the caller gave. Spec: mark the header optional if the API works without it.",
  ),
  row(
    "LS-REQ-HEADER-SCHEMA", "header-schema", "Request header value breaks its declared schema", "medium", "gating",
    `A header or cookie the spec declares was sent with a value its schema rejects, or a header the contract fixes has another value than the contract gives. ${WIRE} Usual causes: a list joined with the wrong separator, a number or boolean written in another form, an Accept header that does not name the declared response media type.`,
    "SDK, CLI, MCP or docs: serialize the header as the spec's style and schema say.",
  ),
  row(
    "LS-REQ-CONTENT-TYPE", "request-content-type", "Request body has a media type the spec does not declare", "high", "gating",
    `The request has a body whose Content-Type is missing or is not one of the media types the operation declares. ${WIRE} Usual causes: JSON sent where the spec declares a form or multipart body, a missing Content-Type on a hand-built request.`,
    "SDK, CLI, MCP or docs: encode the body in a media type the operation declares and name it in Content-Type.",
  ),
  row(
    "LS-REQ-BODY-UNDECLARED", "body-undeclared", "Request has a body on an operation that declares none", "low", "advisory",
    `A GET, HEAD or DELETE request carries body bytes and the operation declares no request body. Some servers and proxies reject or drop such a body. ${WIRE} Usual cause: the client writes an empty JSON object on every request.`,
    "SDK, CLI, MCP or docs: send no body when the operation declares none.",
  ),
  row(
    "LS-REQ-QUERY-STYLE", "query-style", "Query parameter is not written in its declared style", "high", "gating",
    `The query cannot be read back with the style and explode the spec declares for the parameter (form, spaceDelimited, pipeDelimited, deepObject). ${WIRE} Usual causes: an object written as [object Object] or as JSON, a deepObject written as plain form keys, an array joined with commas where the spec says repeated keys.`,
    "SDK, CLI, MCP or docs: serialize the parameter with the declared style and explode. Spec: correct style and explode if the API reads the other form.",
  ),
  row(
    "LS-REQ-PARAM-MISSING", "param-missing", "Required parameter is not sent", "high", "gating",
    `A path or query parameter the spec marks required, or one the case requires, is not on the request. ${WIRE} Usual causes: the client renamed the parameter, drops values it considers empty (0, false, an empty string), or has no argument for it.`,
    "SDK, CLI, MCP or docs: send every required parameter under its wire name. Spec: mark it optional if the API works without it.",
  ),
  row(
    "LS-REQ-PARAM-SCHEMA", "param-schema", "Parameter value breaks its declared schema", "high", "gating",
    `A path or query parameter was sent and its decoded value fails the parameter's schema (type, enum, range, format). ${WIRE} Usual causes: a number sent as text that is not a number, a value outside the enum, a path parameter in another style than declared.`,
    "SDK, CLI, MCP or docs: send the value in the declared type. Input: the value the caller gave is not valid for the spec.",
  ),
  row(
    "LS-REQ-PATH-VALUE", "path-value", "Path names another value than the call's input gives", "high", "gating",
    `A path parameter on the wire is valid for its schema and is not the value the call was given: the request addresses another record. ${WIRE} Usual causes: the client puts another argument into the path (an account id where the order id belongs), reuses the id of an earlier call, or rewrites the id on the way.`,
    "SDK, CLI, MCP or docs: put the value the caller gave for this parameter into the path, unchanged.",
  ),
  row(
    "LS-REQ-QUERY-VALUE", "query-value", "Query differs from what the call's input gives under the spec's styles", "high", "gating",
    `The query pairs on the wire are not the pairs the spec's styles produce for the input of the call: a value was changed, sent twice, or sent under a name the case forbids. ${WIRE} Usual causes: a default the client adds on its own, a value changed on the way (a cursor, a limit), a parameter sent in two styles at once.`,
    "SDK, CLI, MCP or docs: send exactly the values the caller gave, once, in the declared style.",
  ),
  row(
    "LS-REQ-QUERY-UNDECLARED", "query-undeclared", "Request sends a query key the spec does not declare", "medium", "gating",
    `A key in the query is not a declared parameter of the operation and is not a query credential. ${WIRE} Usual causes: a misspelled parameter name, a parameter of another operation, a parameter the API reads and the spec never added.`,
    "SDK, CLI, MCP or docs: send only declared parameters, under their wire names. Spec: declare the parameter if the API reads it.",
  ),
  row(
    "LS-REQ-NOT-SENT", "not-sent", "The call ended in an error before any request was sent", "high", "gating",
    "The subject was given a call the spec accepts, raised an error of its own, and no request reached the wire. The proof is the returned error and an empty call window. Confirm by hand: make the same call with the subject and watch the network. Usual causes: a client that fails while building the request (a missing import, a broken serializer), client-side validation stricter than the spec, a CLI that rejects a declared flag.",
    "SDK, CLI, MCP or docs: build and send the request for every input the spec accepts.",
  ),
  row(
    "LS-REQ-INPUT-REFUSED", "input-refused", "The subject refused an input the spec accepts, and sent nothing", "medium", "advisory",
    "A CLI exited with its usage code, or an MCP server answered invalid params, for a call the spec accepts, and no request reached the wire. Advisory: the surface says itself that it does not take this input (a CLI without file upload, a flag it does not have), and the arguments were built by the engine's host for that surface. Confirm by hand: run the command in the evidence. Usual causes: the surface leaves an input kind out by design, a declared parameter with no flag, validation stricter than the spec.",
    "SDK, CLI, MCP or docs: accept every input the spec accepts, or say in the docs which operations the surface leaves out.",
  ),
  row(
    "LS-REQ-TEXT-SPELLING", "text-spelling", "A form or query value is written in a spelling OpenAPI leaves to the implementation", "low", "advisory",
    `The wire carries the value the call was given, in a spelling the spec does not fix: a boolean written True or False, an array of objects in a form written without its index (a[k]=x for a[0][k]=x). OpenAPI defines deepObject for objects of scalars only and leaves the text of typed values to the implementation (OAS 3.1.1, Appendix B, which recommends true and false), so the value is judged and the spelling is only shown. ${WIRE} Usual causes: a Python client that writes str(True), a form serializer that drops the index of a one-item list. Some servers refuse these spellings (Stripe answers Invalid boolean for True).`,
    "SDK, CLI, MCP or docs: write booleans as true and false and index every array item. Spec: say which spelling the API reads.",
  ),
  row(
    "LS-REQ-BODY-MISSING", "body-missing", "Request has no body where one is required or was given", "high", "gating",
    `The operation requires a request body, or the call was given a body with content, and the request has no body bytes. An optional body the call left empty is not reported. ${WIRE} Usual causes: the client takes the body argument and never writes it, or writes it only for some methods.`,
    "SDK, CLI, MCP or docs: write the body the caller gave.",
  ),
  row(
    "LS-REQ-BODY-MALFORMED", "body-malformed", "Request body cannot be read as its own media type", "high", "gating",
    `The body does not parse as the media type its Content-Type names (broken JSON, a multipart body without its boundary, a recording cut short). ${WIRE} Usual causes: a body encoded twice, a string written where an object was meant, a wrong boundary parameter.`,
    "SDK, CLI, MCP or docs: encode the body once, in the media type the Content-Type names.",
  ),
  row(
    "LS-REQ-BODY-SCHEMA", "body-schema", "Request body breaks the declared schema", "high", "gating",
    `The decoded request body fails the schema the operation declares for it; the evidence names the failing keyword and where it is in the spec. ${WIRE} Usual causes: a number sent as a string, a value outside an enum, a field the closed schema does not declare, a missing required field, a string over maxLength.`,
    "SDK, CLI, MCP or docs: send the body in the declared types and with the required fields. Input: the value the caller gave is not valid for the spec. Spec: correct the schema if the API accepts what was sent.",
  ),
  row(
    "LS-REQ-BODY-FIELD-DROPPED", "body-field-dropped", "A body field the caller gave is not on the wire", "high", "gating",
    `The call's input holds a field and the request body does not. ${WIRE} Usual causes: the client's input type has no member for the field, the field is filtered as empty (0, false, an empty list), a nested object is flattened and a key lost.`,
    "SDK, CLI, MCP or docs: write every field the caller gave under its wire name.",
  ),
  row(
    "LS-REQ-BODY-FIELD-CHANGED", "body-field-changed", "A body field is on the wire with another value than the caller gave", "high", "gating",
    `The request body holds the field, with a value that differs from the input of the call. ${WIRE} Usual causes: a number turned into text or rounded, a date reformatted, an amount scaled, a key order or case conversion that changed a value.`,
    "SDK, CLI, MCP or docs: write the value as given, in the declared type.",
  ),
  row(
    "LS-REQ-BODY-FIELD-ADDED", "body-field-added", "The request body holds a field the caller did not give", "medium", "gating",
    `A field is on the wire that is not in the input of the call and is not a default the spec declares for it. ${WIRE} Usual causes: a client-side default the spec does not have, a null written for every unset field, a field of another operation's body.`,
    "SDK, CLI, MCP or docs: send only what the caller gave, plus defaults the spec declares.",
  ),
  row(
    "LS-REQ-READONLY-SENT", "readonly-sent", "Request sends a property the spec marks readOnly", "low", "advisory",
    `The request body carries a property whose schema says readOnly: the API owns the value and may ignore or reject it. ${WIRE} Usual causes: one model type used for both the request and the response, a read-then-write round trip that sends the whole object back.`,
    "SDK, CLI, MCP or docs: leave readOnly properties out of requests. Spec: remove readOnly if the API accepts the property.",
  ),

  /* ----------------------------------------------------------- response */
  row(
    "LS-RES-STATUS-UNDECLARED", "status-undeclared", "Response status is not declared for the operation", "high", "gating",
    `The target answered with a status the operation declares neither by code, by range (4XX) nor by default. ${RESPONSE} Usual causes: the spec lists only the success status, the API changed a status (200 to 201, 404 to 410), an error from a gateway in front of the API.`,
    "API: answer with a declared status. Spec: declare the status and its body.",
  ),
  row(
    "LS-RES-CONTENT-TYPE", "response-content-type", "Response media type is not declared for this status", "high", "gating",
    `The response has a body whose Content-Type is missing or is not one the spec declares for the status. ${RESPONSE} Usual causes: text/plain or text/html where JSON is declared, a vendor media type the spec does not list.`,
    "API: send a declared media type. Spec: declare the media type the API sends.",
  ),
  row(
    "LS-RES-HEADER-MISSING", "response-header-missing", "Required response header is missing", "medium", "gating",
    `The spec declares a required header on the response for this status and the answer does not carry it. ${RESPONSE} Usual causes: a proxy that strips the header, a header only sent on some paths (a rate limit header, a Location on create).`,
    "API: send the header. Spec: mark it optional.",
  ),
  row(
    "LS-RES-SCHEMA", "response-schema", "Response body breaks the declared schema", "high", "gating",
    `The decoded response body fails the schema the spec declares for the status and media type; the evidence names the failing keyword and where it is in the spec. A client generated from the spec will fail to read the value or will hand a wrong value to its caller. ${RESPONSE} Usual causes: a required field the API no longer sends, a field whose type changed, a null where the spec does not allow one, a value outside an enum, an envelope the spec does not describe.`,
    "API: answer in the declared shape. Spec: change the schema to what the API sends, then regenerate the clients.",
  ),
  row(
    "LS-RES-PAGINATION", "pagination-field", "A pagination field of the response is missing or has the wrong type", "high", "gating",
    `The spec's pagination reads fields of the response (the item list, the next cursor, has_more, a page count). One of them is absent where it must be present, or has a type a pager cannot use. A client that pages on it stops early or loops. ${RESPONSE} Usual causes: a cursor changed from text to a number or an object, the item list moved under another key.`,
    "API: send the pagination fields in the declared type. Spec: describe the pagination the API really uses.",
  ),
  row(
    "LS-RES-FIELD-UNDECLARED", "response-field-undeclared", "Response holds a field the spec does not declare", "low", "advisory",
    `The response body carries a property that the schema, which is not closed, does not list. Nothing breaks, and no client generated from the spec can show the field. ${RESPONSE} Usual cause: the API added a field and the spec is behind.`,
    "Spec: declare the field. API: stop sending it if it is not meant to be public.",
  ),
  row(
    "LS-RES-WRITEONLY-RETURNED", "writeonly-returned", "Response returns a property the spec marks writeOnly", "low", "advisory",
    `The response body carries a property whose schema says writeOnly (a password, a secret). ${RESPONSE} Usual causes: one model type used for both directions, an API that echoes its input.`,
    "API: leave writeOnly properties out of responses. Spec: remove writeOnly if the property is meant to be returned.",
  ),

  /* ----------------------------------------------------- the API, live only */
  row(
    "LS-API-ROUTE-MISSING", "route-missing", "The API does not serve a route the spec declares", "critical", "gating",
    `On a live target a request to a declared route, built from ids this target returned earlier (or with no id at all), was answered 404 or 405. Every client generated from the spec fails on this operation. ${RESPONSE} Usual causes: the route was removed or renamed, it is served under another base path or version, it needs a feature flag the account does not have.`,
    "API: serve the route. Spec: remove or rename the operation, then regenerate the clients.",
  ),
  row(
    "LS-API-AUTH-REQUIRED", "auth-required", "The API asks for a credential on an operation the spec declares open", "high", "gating",
    `On a live target an operation with no security requirement was answered 401 or 403. ${RESPONSE} Usual causes: the spec has no security on the operation or at the root, a gateway that protects every route.`,
    "Spec: declare the security the API enforces. API: open the route if it is meant to be public.",
  ),
  row(
    "LS-API-REJECTS-VALID", "rejects-valid", "The API rejects a request the spec says is valid", "high", "gating",
    `On a live target the control request, built from the spec alone and valid against it, was answered with a 4xx. Either the spec allows something the API does not, or the value the engine chose is not acceptable for a reason the spec does not state. It is blamed on the API only when it repeats with a second seed. ${RESPONSE} Usual causes: a required field the spec marks optional, a format or range the spec does not state, a business rule (an unknown id, a closed account).`,
    "API: accept what the spec declares. Spec: add the constraint the API enforces.",
  ),

  /* ----------------------------------------------------------- attempts */
  row(
    "LS-ATT-UNSAFE-REPEATED", "double-post", "A non-idempotent request was sent more than once with no idempotency key", "critical", "gating",
    "One call caused more requests than the call allows on an operation that is not safe to repeat (a POST that creates or charges), and no attempt carried an idempotency key. The API cannot tell the second request from a new order or payment. Confirm by hand: run the repro command and count the requests with the same method and path in the recorded window. Usual causes: a retry on timeout or 5xx that does not check the method, a request sent once by the client and once by a wrapper.",
    "SDK, CLI or MCP: do not repeat an unsafe request unless the same idempotency key is on every attempt.",
  ),
  row(
    "LS-ATT-KEY-MISSING", "key-missing", "An attempt has no idempotency key although the kit is set to send one", "high", "gating",
    "The kit's idempotency policy is to send a key when the operation declares the header, the operation declares it, and at least one attempt has none. Confirm by hand: read the idempotency header on every request of the recorded window. Usual causes: the key is only written on the first attempt, or only for some body types.",
    "SDK, CLI or MCP: write the key on every attempt of an operation that declares the header.",
  ),
  row(
    "LS-ATT-KEY-UNSTABLE", "key-unstable", "The idempotency key changes between attempts of one call", "high", "gating",
    "Two attempts of the same call carry different idempotency keys, so the API treats the retry as a new request. Confirm by hand: compare the idempotency header of the attempts in the recorded window. Usual cause: the key is generated inside the send loop and not once per call.",
    "SDK, CLI or MCP: make the key once per call and send the same one on every attempt.",
  ),
  row(
    "LS-ATT-NO-RETRY", "no-retry", "A retryable failure was not tried again", "low", "advisory",
    "The stand-in answered a safe or keyed call with a retryable failure, the subject was configured to retry, and it sent one request only. Confirm by hand: run the repro command and count the attempts. Usual causes: retries are off for this method or status, the option name for retries differs.",
    "SDK, CLI or MCP: retry safe and keyed requests on 408, 429 and 5xx when retries are configured.",
  ),
  row(
    "LS-ATT-RETRIED-4XX", "retried-4xx", "A request that failed with a client error was sent again", "medium", "gating",
    "The subject repeated a request after a 4xx other than 408, 409 and 429. The same request will get the same answer; repeating it costs rate limit and can lock an account. Confirm by hand: read the statuses of the attempts in the recorded window. Usual cause: the retry rule tests for 'not 2xx' instead of a list of statuses.",
    "SDK, CLI or MCP: retry only on 408, 409, 429 and 5xx.",
  ),
  row(
    "LS-ATT-RETRY-AFTER-IGNORED", "retry-after-ignored", "The next attempt came sooner than Retry-After asked", "medium", "gating",
    "The answer carried Retry-After with a number of seconds and the next attempt arrived in less than 0.8 times that. Confirm by hand: compare the start times of the two attempts in the recorded window with the header. Usual causes: the header is not read, or read as milliseconds.",
    "SDK, CLI or MCP: wait at least the Retry-After time before the next attempt.",
  ),
  row(
    "LS-ATT-TOO-MANY", "too-many-attempts", "More attempts were made than the retry limit allows", "medium", "gating",
    "The subject sent more requests for one call than its configured maxRetries plus the first attempt. Confirm by hand: count the attempts in the recorded window. Usual causes: an off-by-one in the retry loop, two retry layers on top of each other.",
    "SDK, CLI or MCP: stop after maxRetries retries.",
  ),
  row(
    "LS-ATT-BODY-CHANGED", "body-changed", "The request body differs between attempts of one call", "high", "gating",
    "Two attempts of the same call carry different body bytes. A retry must send the request that failed. Confirm by hand: compare the body hashes of the attempts in the recorded window. Usual causes: a stream body that was consumed by the first attempt, a timestamp or nonce written inside the send loop.",
    "SDK, CLI or MCP: build the body once per call and send the same bytes on every attempt.",
  ),

  /* ------------------------------------------------------------- decode */
  row(
    "LS-DEC-THREW-ON-SUCCESS", "threw-on-success", "The call failed although the API answered with success", "high", "gating",
    "The wire shows a 2xx answer and the subject returned an error to its caller. Confirm by hand: run the repro command and read the error next to the recorded response. Usual causes: a strict model that rejects a null or an unknown enum value, a response parsed as the wrong type, an empty body read as JSON.",
    "SDK, CLI or MCP: read every response the spec declares as success without failing.",
  ),
  row(
    "LS-DEC-FORWARD-COMPAT", "forward-compat", "The call fails when the API adds something a compatible change may add", "high", "advisory",
    "The answer was a valid success response with one compatible change (an unknown field, a new enum value, a dropped optional field, an unknown variant, an integer above 2^53) and the subject returned an error. The next harmless API release will break this client. Confirm by hand: run the repro command; the case tag names the change. Usual causes: closed models, enums without an unknown member, numbers read as 32 bit or as doubles.",
    "SDK, CLI or MCP: ignore unknown fields, keep unknown enum values and variants, and read large integers without loss.",
  ),
  row(
    "LS-DEC-ERROR-STATUS-LOST", "error-status-lost", "The error the caller gets does not carry the HTTP status", "medium", "gating",
    "The API answered with an error status and the subject's error has no status, or another one. A caller cannot tell a 404 from a 429. Confirm by hand: run the repro command and compare the error's status with the recorded response. Usual causes: a generic error type, a status read from the body instead of the response line.",
    "SDK, CLI or MCP: put the HTTP status of the response on the error.",
  ),
  row(
    "LS-DEC-ERROR-SWALLOWED", "error-swallowed", "The call returned a value although the API answered with an error", "high", "gating",
    "The wire shows an error status and the subject returned a normal value. The caller takes a failed request for a success. Confirm by hand: run the repro command and read the returned value next to the recorded status. Usual causes: the status is never checked, an error body is decoded as the success type.",
    "SDK, CLI or MCP: fail the call on every status the spec does not declare as success.",
  ),
  row(
    "LS-DEC-FIELD-DROPPED", "field-dropped", "A declared response field is on the wire and not in the returned value", "high", "gating",
    "The response body carries a field the schema declares and the value the subject returned does not hold it. Confirm by hand: run the repro command and compare the returned value with the recorded body. Usual causes: the model type has no member for the field, a wrong wire name in the mapping.",
    "SDK, CLI or MCP: map every declared field of the response into the returned value.",
  ),
  row(
    "LS-DEC-VALUE-CHANGED", "value-changed", "A returned value differs from the value on the wire", "high", "gating",
    "The value the subject returned for a field is not the value in the response it received (with the anchor /id: the caller gets another resource id than the API sent). Confirm by hand: run the repro command and compare the field in the returned value and in the recorded body. Usual causes: a large integer read as a double, a number rounded, a date shifted by a time zone, two fields mapped to each other.",
    "SDK, CLI or MCP: return the wire value unchanged.",
  ),
  row(
    "LS-DEC-ITEMS-DROPPED", "items-dropped", "Fewer items were returned than the API sent", "high", "gating",
    "The pages on the wire hold more items than the subject handed to its caller. Confirm by hand: run the repro command and count the items of the recorded pages and of the returned list. Usual causes: the pager stops after the first page, the last page is dropped, items that fail to parse are skipped in silence.",
    "SDK, CLI or MCP: return every item of every page that was read.",
  ),
  row(
    "LS-DEC-EMPTY-RESULT", "empty-result", "The call returned nothing although the response had a body", "high", "gating",
    "The response carried a non-empty body and the subject returned null or an empty object. Confirm by hand: run the repro command and compare the returned value with the recorded body. Usual causes: the body is never read, the wrong key of an envelope is unwrapped.",
    "SDK, CLI or MCP: decode the response body and return it.",
  ),

  /* ------------------------------------------------- static types (TypeScript) */
  row(
    "LS-TYPE-FIELD-MISSING", "type-field-missing", "The declared return type lacks a field the response schema declares", "medium", "advisory",
    "Read from the subject's TypeScript declarations without running anything: the type a method returns has no member for a property the success response schema declares, so typed code cannot read it. Confirm by hand: open the declaration of the method's return type and look for the property the evidence names. Usual causes: types generated from an older spec, a hand-written model that was not updated.",
    "SDK: add the property to the return type. Spec: remove the property if the API does not return it.",
  ),
  row(
    "LS-TYPE-FIELD-UNDECLARED", "type-field-undeclared", "The declared return type has a field the response schema does not declare", "low", "advisory",
    "Read from the subject's TypeScript declarations without running anything: the type a method returns has a member the success response schema, which lists its properties, does not name. Typed code can read a value the contract does not promise. Confirm by hand: open the declaration of the method's return type and compare its members with the schema at the pointer in the evidence. Usual causes: a field the API returns and the spec never added, a renamed property.",
    "Spec: declare the property if the API returns it. SDK: remove it from the type if it does not.",
  ),

  /* --------------------------------------------------- kit, spec, engine */
  row(
    "LS-KIT-COMPILE", "kit-compile", "The subject does not load, build or typecheck", "critical", "gating",
    "The SDK, CLI or MCP server could not be imported, built or typechecked, so no operation of it could be called. The evidence holds the compiler's or the runtime's own words. Confirm by hand: build the package with its own toolchain (tsc, go build, python -c import). Usual causes: generated code that does not compile, a missing dependency, a broken entry point.",
    "SDK, CLI or MCP: make the package build and import from a clean checkout.",
  ),
  row(
    "LS-KIT-CONSTRUCT-DROPPED", "construct-dropped", "The kit's input type cannot express something the spec requires", "medium", "advisory",
    "The spec declares a construct on an input (for example an anyOf of required groups) and the kit's own type for that input cannot express it, so a caller can build a request the API rejects, with no error from the kit. Confirm by hand: read the spec pointer in the evidence and the kit's type for the operation. Usual cause: the generator lowers the construct to plain optional fields.",
    "SDK, CLI or MCP: carry the construct in the input type, or check it before sending.",
  ),
  row(
    "LS-KIT-NOT-JUDGED", "not-judged", "The package could not be read well enough to judge it", "info", "advisory",
    "The reader abstained on a published package: its client and methods could not be mapped to operations of the spec, so every operation is unproven for this subject. This says nothing about the package's quality. Confirm by hand: the report lists what the reader could not resolve. Usual causes: a client built at run time, a language or layout the reader does not cover.",
    "Input: give a bindings file for the package, or audit a version the reader covers.",
  ),
  row(
    "LS-FLOW-STATUS", "flow-status", "A scenario step got another status than the one it expects", "high", "gating",
    "A step of an authored scenario states the status it expects (expect.status) and the answer carried another one. The proof is the exchange. On the stand-in the answer is the stand-in's own and the finding is set aside. Confirm by hand: send the step's request and read the status. Usual causes: the API's behavior changed, the scenario was written for other data, a credential with other rights.",
    "API or scenario: make the two agree; the scenario states what the author holds to be right.",
  ),
  row(
    "LS-FLOW-NOT-GONE", "flow-not-gone", "A record the run deleted still answers", "medium", "advisory",
    "The flow deleted a record it had created, the delete was accepted, and the read that follows did not answer 404 or 410. Advisory: an API that keeps deleted records readable (a soft delete) answers like this by design. Confirm by hand: delete a record and read it. Usual causes: a soft delete, a delete that is queued, a cache in front of the read.",
    "API or spec: say in the spec what a read after a delete answers.",
  ),
  row(
    "LS-SPEC-KEYWORD-NOT-JUDGED", "keyword-not-judged", "A schema keyword of the spec is not asserted by the engine", "info", "advisory",
    "A schema that was used holds a keyword this engine does not assert (unevaluatedProperties, unevaluatedItems, $dynamicRef, contentSchema), a reference that does not resolve, or a schema the validator refused to compile. Values under it were judged without that keyword, so an empty result there is not a proof. Confirm by hand: read the pointer in the evidence. Usual cause: an OpenAPI 3.1 document that uses the newer JSON Schema keywords.",
    "Lockstep: assert the keyword. Spec: none needed.",
  ),
  row(
    "LS-SPEC-EXAMPLE-INVALID", "example-invalid", "An example in the spec fails its own schema", "low", "advisory",
    "An example or default the spec declares for a parameter, a request body or a response does not pass the schema it sits under. The example is not used as an input. A run reports these as one count in its notes (real specs carry hundreds), not as one finding each; blame reads them when an answer breaks the same keyword. Docs and mock servers built from the spec show a value the API's own contract rejects. Confirm by hand: validate the example at the pointer against the schema beside it. Usual causes: a schema that was tightened after the example was written, a copied example of another type.",
    "Spec: correct the example or the schema.",
  ),
];

export const CODES: Readonly<Record<string, CodeInfo>> = Object.freeze(Object.fromEntries(ROWS));

export function codeInfo(code: string): CodeInfo | undefined {
  return Object.hasOwn(CODES, code) ? CODES[code] : undefined;
}
