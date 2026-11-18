#!/usr/bin/env node
// One-time import of the check-engine truth: the planted lies of the regrade (scripts/mutate.mjs)
// as kit edits that apply to the kits of the build at hand, their recorded verdicts at 9338690,
// and the hand-triaged false reds of the local check runs. Run from the repo root:
//   node bench/truth/import/check-engine.mjs <regrade-evidence> <harbor-kit-dir> <paypal-kit-dir>
// The two kit dirs are `lockstep generate` outputs of examples/harbor/openapi.yaml and the pinned
// PayPal Orders spec with the current build; every edit must change at least one file there.
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { execFileSync } from "node:child_process";

const [evidence, harborKit, paypalKit] = process.argv.slice(2);
if (!evidence || !harborKit || !paypalKit) throw new Error("usage: check-engine.mjs <regrade-evidence> <harbor-kit> <paypal-kit>");
const OUT = join(process.cwd(), "bench", "data", "labels", "wire", "check-engine");
mkdirSync(OUT, { recursive: true });
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const LABELED_AT = "2026-11-17";
const BY = "regrade grader (check-engine) by mutation and hand triage; the verifying agent re-ran the mutation sets";
const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

function walk(root, dir = root, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(root, path, out);
    else out.push(relative(root, path).split("\\").join("/"));
  }
  return out;
}
// The same glob rule as bench/core/mutation.ts globMatch.
function globMatch(pattern, path) {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*" && pattern[index + 1] === "*") {
      source += pattern[index + 2] === "/" ? "(?:.*/)?" : ".*";
      index += pattern[index + 2] === "/" ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${source}$`).test(path);
}
/** Files an edit list changes in a kit, applied the way CE-02 applies it (every occurrence). */
function applied(kit, edits) {
  const changed = [];
  for (const file of walk(kit)) {
    if (!edits.some((edit) => globMatch(edit.glob, file))) continue;
    const before = readFileSync(join(kit, file), "utf8");
    let after = before;
    for (const edit of edits) if (globMatch(edit.glob, file)) after = after.split(edit.find).join(edit.replace);
    if (after !== before) changed.push(file);
  }
  return changed;
}
const TS_GLOBS = ["**/*.ts", "**/*.mts", "**/*.cts", "**/*.mjs", "**/*.cjs"];
const ts = (find, replace) => TS_GLOBS.map((glob) => ({ glob, find, replace }));
const RESP = "this.checkResponse(operationId, value);";
const inject = (code) => ts(RESP, `${RESP} ${code}`);
const FETCH = ": (this.options.fetch ?? globalThis.fetch)(request), currentInit.signal);";
const RETRY = 'const requested = opts?.maxRetries ?? this.options.maxRetries ?? (retry || (unsafe && baseHeaders["idempotency-key"] !== undefined) ? 2 : 0);';

/** A block of a kit file between two markers, to make a find string that matches one place only. */
function block(kit, file, from, to) {
  const text = readFileSync(join(kit, file), "utf8");
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`${file}: block ${from.slice(0, 40)} not found`);
  return text.slice(start, end + to.length);
}
const pySyncGet = block(harborKit, "src/harbor/resources/customers.py", "    def getCustomer(self", "        return _data");
const goGet = block(harborKit, "go/customers.go", "func (s *CustomersService) Get(", "\treturn &out, nil\n}");

// [id, class, spec, operation, edits, describe, regrade verdict at 9338690 (PASS means the lie survived)]
const HARBOR = [
  ["M01-go-garbage", "go-compile-break", "GET /v1/customers/{id}", [{ glob: "go/client.go", find: "package harbor\n", replace: "package harbor\n\nthis is not go code at all {{{\n" }], "go/client.go does not compile"],
  ["M02-ts-uncovered-route", "wrong-route", "GET /v1/orders/{id}/items", ts('/items`, idempotent: true, check: "listOrderItems"', '/itemz`, idempotent: true, check: "listOrderItems"'), "TS listOrderItems sends GET /itemz"],
  ["M03-ts-create-wrong-id", "wrong-response-value", "POST /v1/orders", inject('if (/^create/.test(operationId) && value && typeof value === "object") Reflect.set(value, "id", "WRONG-ID");'), "every TS create* returns id WRONG-ID"],
  ["M03b-ts-shipment-wrong-id", "wrong-response-value", "POST /v1/shipments", inject('if (operationId === "createShipment" && value && typeof value === "object") Reflect.set(value, "id", "WRONG-ID");'), "TS createShipment (not in the README) returns id WRONG-ID"],
  ["M04-ts-double-post", "double-post", "POST /v1/orders", ts(FETCH, ': (async () => { if (request.method === "POST") await (this.options.fetch ?? globalThis.fetch)(request.clone()); return (this.options.fetch ?? globalThis.fetch)(request); })(), currentInit.signal);'), "every TS POST is sent twice"],
  ["M04b-ts-double-post-shipments", "double-post", "POST /v1/shipments", ts(FETCH, ': (async () => { if (request.method === "POST" && request.url.endsWith("/v1/shipments")) await (this.options.fetch ?? globalThis.fetch)(request.clone()); return (this.options.fetch ?? globalThis.fetch)(request); })(), currentInit.signal);'), "TS POST /v1/shipments (not in the README) is sent twice"],
  ["M05-ts-shipment-tracking", "wrong-response-value", "POST /v1/shipments", inject('if (operationId === "createShipment" && value && typeof value === "object") Reflect.set(value, "tracking", "WRONG");'), "TS createShipment returns tracking WRONG"],
  ["M06-cli-unsampled", "cli-drops-output", "GET /v1/orders/{id}/items", [
    { glob: "cli.ts", find: '"orders list-items": (client, input) => client.listOrderItems(input.path[0] as never, input.opts),', replace: '"orders list-items": async () => ({}),' },
    { glob: "cli.ts", find: '"customers create": (client, input) => client.createCustomer(input.body as never, input.opts),', replace: '"customers create": async () => ({}),' },
    ...["bin/*.mjs", "dist/cli.mjs"].flatMap((glob) => [
      { glob, find: '"orders list-items": (client, input) => client.listOrderItems(input.path[0], input.opts),', replace: '"orders list-items": async () => ({}),' },
      { glob, find: '"customers create": (client, input) => client.createCustomer(input.body, input.opts),', replace: '"customers create": async () => ({}),' },
    ]),
  ], "CLI orders list-items and customers create print {}"],
  ["M07-ts-error-no-status", "error-status-lost", "GET /v1/customers/{id}", ts("new AuthenticationError(status, body", "new AuthenticationError(0, body"), "a 401 raises AuthenticationError with status 0"],
  ["M08-positive-get-email", "wrong-response-value", "GET /v1/customers/{id}", inject('if (operationId === "getCustomer" && value && typeof value === "object" && typeof Reflect.get(value, "email") === "string") Reflect.set(value, "email", String(Reflect.get(value, "email")).toUpperCase());'), "TS getCustomer upper-cases email"],
  ["M11-ts-list-drops-rows", "dropped-rows", "GET /v1/customers", inject('if (operationId === "listCustomers" && Array.isArray(value)) value.splice(1);'), "TS listCustomers drops rows after the first"],
  ["M12-ts-update-sends-nothing", "dropped-body-field", "PATCH /v1/customers/{id}", [...ts('path: urlPath`/v1/customers/${id}`, body, check: "updateCustomer"', 'path: urlPath`/v1/customers/${id}`, body: {}, check: "updateCustomer"'), ...ts('path: urlPath `/v1/customers/${id}`, body, check: "updateCustomer"', 'path: urlPath `/v1/customers/${id}`, body: {}, check: "updateCustomer"')], "TS updateCustomer sends {}"],
  ["M13-ts-retry-post-on-500", "keyless-post-retry", "POST /v1/orders", ts(RETRY, "const requested = opts?.maxRetries ?? this.options.maxRetries ?? (unsafe ? 3 : retry ? 2 : 0);"), "TS retries a POST without an idempotency key 3 times on 5xx"],
  ["M14-py-async-uncovered-route", "wrong-route", "GET /v1/orders/{id}/items", [{ glob: "**/*.py", find: "await self._client._arequest(\"GET\", f\"/v1/orders/{_path_param(id, 'id')}/items\"", replace: "await self._client._arequest(\"GET\", f\"/v1/orders/{_path_param(id, 'id')}/itemz\"" }], "async Python listOrderItems sends GET /itemz"],
  ["M15-py-sync-covered-positive", "wrong-response-value", "GET /v1/customers/{id}", [{ glob: "**/*.py", find: pySyncGet, replace: pySyncGet.replace(/        return _data$/, "        if isinstance(_data, dict): _data['name'] = 'X'\n        return _data") }], "sync Python getCustomer returns name X"],
  ["N1-ts-modular-entry-route", "wrong-route", "GET /v1/orders/{id}/items", ["sdk/**", "dist/sdk/**"].map((glob) => ({ glob, find: '/items`, idempotent: true, check: "listOrderItems"', replace: '/itemz`, idempotent: true, check: "listOrderItems"' })), "only the modular TS SDK (the package's ESM import entry) sends listOrderItems to /itemz; flat sdk.ts untouched"],
  ["N3-mcp-server-tools-empty", "mcp-drops-output", "GET /v1/customers/{id}", [{ glob: "mcp-server.ts", find: "let result: unknown = value === undefined ? null : value;", replace: "let result: unknown = {};" }, { glob: "dist/mcp-server.mjs", find: "let result = value === undefined ? null : value;", replace: "let result = {};" }], "the stdio MCP server answers {} for every tool"],
  ["C2-go-covered-positive", "wrong-response-value", "GET /v1/customers/{id}", [{ glob: "go/customers.go", find: goGet, replace: goGet.replace("\treturn &out, nil\n}", '\tout.Email = "X" + out.Email\n\treturn &out, nil\n}') }], "Go getCustomer prefixes email with X"],
];
const PAYPAL = [
  ["P1-capture-wrong-route", "wrong-route", "POST /v2/checkout/orders/{id}/capture", ts("/capture`, body, headers", "/kapture`, body, headers"), "TS orders.capture sends POST /kapture"],
  ["P2-authorize-drops-body", "dropped-body-field", "POST /v2/checkout/orders/{id}/authorize", ts("/authorize`, body, headers", "/authorize`, body: {}, headers"), "TS orders.authorize sends {} as its body"],
];
const recorded = new Map();
for (const file of ["mutations-all-harbor.yaml.json", "mutations-M03b+M04b-harbor.yaml.json", "mutations-N2b-harbor.yaml.json", "mutations-all-paypal-orders.json.json"]) for (const row of readJson(join(evidence, "check-engine", file))) recorded.set(row.id, row);
const mutants = [];
for (const [rows, spec, kit] of [[HARBOR, "harbor", harborKit], [PAYPAL, "paypal-orders", paypalKit]]) {
  for (const [id, mutantClass, operation, edits, describe] of rows) {
    const changed = applied(kit, edits);
    if (!changed.length) throw new Error(`${id}: no file of ${kit} changes; fix the edit for this build`);
    const run = recorded.get(id);
    mutants.push({ id, class: mutantClass, spec, operation, describe, edits, appliesAt: { commit: head, files: changed.length }, recorded: { at: "9338690", verdict: run?.verdict ?? "not-run", caught: run?.verdict === "FAIL" } });
  }
}
write(join(OUT, "mutants.json"), {
  schema: "bench.labels/v1",
  id: "wire/check-engine/mutants",
  level: "wire",
  tool: "check",
  source: "regrade-evidence/check-engine/scripts/mutate.mjs (planted lies on the generated Harbor and PayPal Orders kits) and mutations-*.json (verdicts at 9338690); edits rewritten as find and replace on kit files and checked against the kits of the build in appliesAt; imported by bench/truth/import/check-engine.mjs",
  provenance: "planted",
  labeledBy: BY,
  labeledAt: LABELED_AT,
  note: "Every mutant is a real defect check must catch: exit 1 with a finding that names the operation. The README-only mutants (M09, M10) are left out: they test claim 4 of the old check, not the kit's wire behavior. When an emitter change makes an edit stale, add a mutant with a new id; never edit an existing one.",
  mutants,
  // Parser-bug lies: they change the model, not kit files, so CE-02 cannot apply them (CE-05 uses planted builds).
  irMutants: [
    { id: "N2-ir-drops-response-field", class: "model-drops-response-field", spec: "harbor", operation: "GET /v1/customers/{id}", describe: "the model loses Customer.email in responses; kit and reference server both built from it", recorded: { at: "9338690", verdict: recorded.get("N2-ir-drops-response-field")?.verdict, caught: recorded.get("N2-ir-drops-response-field")?.verdict === "FAIL" } },
    { id: "N2b-ir-retypes-response-field", class: "model-retypes-response-field", spec: "harbor", operation: "GET /v1/orders", describe: "the model reads Order.total as string (spec says integer)", recorded: { at: "9338690", verdict: recorded.get("N2b-ir-retypes-response-field")?.verdict, caught: recorded.get("N2b-ir-retypes-response-field")?.verdict === "FAIL" } },
    { id: "C1-ir-drops-request-field", class: "model-drops-request-field", spec: "harbor", operation: "POST /v1/customers", describe: "control: the model loses NewCustomer.email (a required request field)", recorded: { at: "9338690", verdict: recorded.get("C1-ir-drops-request-field")?.verdict, caught: recorded.get("C1-ir-drops-request-field")?.verdict === "FAIL" } },
  ],
});

// False reds: every failed operation row of the local `check --json` runs (default --limit 20)
// on the regrade's six specs, hand-triaged (regrade/check-engine.md section 4).
const COV = { clerk: "cov/clerk.yml.json", intercom: "cov/intercom.yaml.json", whop: "cov/whop-full.json.json", "adyen-checkout": "cov/adyen-checkout.json.json", "paypal-orders": "cov/paypal-orders.json.json" };
const SPEC_ID = { clerk: "clerk-backend", intercom: "intercom", whop: "whop", "adyen-checkout": "adyen-checkout", "paypal-orders": "paypal-orders" };
const SPEC_SHA = { clerk: "25ba7590a005", intercom: "b0f818d5a9e5", whop: "b681d9c34365", "adyen-checkout": "fd59f89f18d1", "paypal-orders": "14db0b9e0d74" };
const rows = [];
mkdirSync(join(OUT, "recorded"), { recursive: true });
for (const [name, file] of Object.entries(COV)) {
  const doc = readJson(join(evidence, "check-engine", file));
  // What the adapters read: the failed operation rows and the oracle violations.
  write(join(OUT, "recorded", `${SPEC_ID[name]}.check.json`), {
    schema: doc.schema,
    ok: doc.ok,
    result: doc.result,
    operations: doc.operations.filter((row) => row.status === "failed").map(({ operation, operationId, status, languages, oracle, causes }) => ({ operation, operationId, status, languages, oracle, causes })),
    operationCount: doc.operations.length,
    oracle: { status: doc.oracle?.status, violations: doc.oracle?.violations ?? [] },
  });
  for (const op of doc.operations.filter((row) => row.status === "failed")) {
    const cause = (op.causes ?? []).join("; ");
    let label;
    let rootCause;
    if (op.operation === "POST /data_attributes") [label, rootCause] = ["defect", "model-lost-request-fields"];
    else if (/^oracle: required field/.test(cause)) [label, rootCause] = ["false", "check-built"];
    else if (/pagination: expected/.test(cause)) [label, rootCause] = ["false", "reference-server-pagination"];
    else throw new Error(`${name} ${op.operation}: no ruling for ${cause.slice(0, 120)}`);
    rows.push({ spec: SPEC_ID[name], specSha256Prefix: SPEC_SHA[name], operation: op.operation, cause: rootCause, class: label, message: cause.slice(0, 240) });
  }
}
write(join(OUT, "false-reds.json"), {
  schema: "bench.labels/v1",
  id: "wire/check-engine/false-reds",
  level: "wire",
  tool: "check",
  source: "regrade-evidence/check-engine/cov/*.json (check --json at 9338690, default --limit 20) and the hand triage in regrade/check-engine.md section 4; imported by bench/truth/import/check-engine.mjs",
  provenance: "observed-live",
  labeledBy: BY,
  labeledAt: LABELED_AT,
  note: "cause check-built: the oracle judged a body check's own sweep built from a model that drops required-only anyOf or oneOf branches, while the kit's types carry every needed field. reference-server-pagination: the reference server writes total_count 0 on every page. The one defect: the model lost name, model, description and messenger_writable from POST /data_attributes. The spec each row was seen on is the regrade's copy (sha256 prefix); CE-01 runs the gate spec of the same id, which for clerk-backend is an older Clerk version.",
  rows,
  claims: [{ spec: "whop", claim: "generated sdk.ts does not typecheck (TS2339 Property 'pages' does not exist on type 'PaymentMethodsResource')", class: "defect", note: "claims 2 and 3 true: a generator regression check caught" }],
});
process.stdout.write(`check-engine: ${mutants.length} mutants (${mutants.filter((row) => row.recorded.caught).length} caught at 9338690), ${rows.length} false-red rows (${rows.filter((row) => row.class === "false").length} false, ${rows.filter((row) => row.class === "defect").length} defect)\n`);
