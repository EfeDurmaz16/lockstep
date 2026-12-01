// go-sdk/W1: every call sends the request the spec describes. The spec is bench's own reading of the
// spec file (bench/core/spec.ts), never the subject's model.
//
// v3: run through the bench Go driver (gocall.ts), as every other go-sdk wire row has been since its
// v2. v2 called through the wirekit Go host, which builds only a client shaped
// NewClient(opts ...sdk.Option) with WithBaseURL and WithAPIKey: on stripe-go it did not compile
// ("undefined: sdk.Option") and on go-github it found no such constructor, so the row said unknown on
// both exemplars for a reason that is the host's, not the SDK's. The checks are those of
// bench/criteria/wire-correctness.ts (the ts-sdk and py-sdk W1), unchanged: for each role the API has,
// the call carries the spec's method and path (goRun compares every request with the spec), each
// optional scalar query parameter given its falsy value (0, false) arrives as "0" or "false", the body
// is the caller's body in a content type the spec declares, and the scripted 2xx comes back as a value
// whose scalar fields match it.
import { bodyJson, bodyText, WirekitError } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import type { RoleBinding, RoleName } from "../../core/roles.js";
import { deref, type SpecModel, type SpecOperation } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { goCall, goRun, type GoCallArgs, type GoCallResult } from "./gocall.js";
import { ref } from "./refs.js";
import { goBindingFor, goModule, goReady } from "./support.js";

const ROLES: readonly RoleName[] = ["list", "get", "create", "update", "delete"];

// The helpers below are those of bench/criteria/wire-correctness.ts, which does not export them.

/** The falsy value a query parameter can take under its schema, or undefined when it cannot (minimum above 0, an enum without it). */
function falsyFor(model: SpecModel, param: SpecOperation["params"][number]): 0 | false | undefined {
  const schema = deref(model.root, param.schema) as Record<string, unknown> | undefined;
  if (!schema || typeof schema !== "object") return undefined;
  const enumValues = Array.isArray(schema.enum) ? schema.enum : undefined;
  if (param.type === "boolean") return enumValues && !enumValues.includes(false) ? undefined : false;
  if (param.type === "integer" || param.type === "number") {
    const minimum = typeof schema.minimum === "number" ? schema.minimum : undefined;
    const exclusive = schema.exclusiveMinimum;
    if (minimum !== undefined && minimum > 0) return undefined;
    if ((typeof exclusive === "number" && exclusive >= 0) || (exclusive === true && minimum === 0)) return undefined;
    if (enumValues && !enumValues.includes(0)) return undefined;
    return 0;
  }
  return undefined;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((item, index) => deepEqual(item, (b as unknown[])[index]));
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  return [...keys].every((key) => deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** The first field where `sent` lost or changed what `given` holds (sent may add defaults the SDK fills). */
function bodyDifference(given: unknown, sent: unknown, path = "$"): string | undefined {
  if (given && typeof given === "object" && !Array.isArray(given)) {
    if (!sent || typeof sent !== "object" || Array.isArray(sent)) return `${path} is ${JSON.stringify(sent)?.slice(0, 60)}`;
    for (const [key, value] of Object.entries(given as Record<string, unknown>)) {
      if (!(key in (sent as Record<string, unknown>))) return `${path}.${key} was not sent`;
      const inner = bodyDifference(value, (sent as Record<string, unknown>)[key], `${path}.${key}`);
      if (inner) return inner;
    }
    return undefined;
  }
  return deepEqual(given, sent) ? undefined : `${path} sent as ${JSON.stringify(sent)?.slice(0, 60)}, given ${JSON.stringify(given)?.slice(0, 60)}`;
}

/** The scripted 2xx body's top-level scalar fields that the returned value lost or changed. */
function responseDifference(scripted: unknown, returned: unknown): string | undefined {
  if (!scripted || typeof scripted !== "object" || Array.isArray(scripted)) return undefined;
  const scalars = Object.entries(scripted as Record<string, unknown>).filter(([, value]) => value !== null && typeof value !== "object");
  if (scalars.length === 0) return undefined;
  if (!returned || typeof returned !== "object") return `the call returned ${JSON.stringify(returned)?.slice(0, 60)}, not the scripted object`;
  for (const [key, value] of scalars) {
    const got = (returned as Record<string, unknown>)[key];
    if (got === undefined) return `the returned value has no ${key}`;
    if (!deepEqual(got, value)) return `the returned ${key} is ${JSON.stringify(got)?.slice(0, 40)}, the response said ${JSON.stringify(value)?.slice(0, 40)}`;
  }
  return undefined;
}

/** Flatten a body the way form encoding writes it: a[b]=v, a[0]=v. */
function formFields(value: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (value === null || value === undefined) return out;
  if (typeof value !== "object") {
    out.set(prefix, String(value));
    return out;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) formFields(item, prefix ? `${prefix}[${key}]` : key, out);
  return out;
}

/** The first field of the given body the form did not send, or sent with another value. */
function formDifference(body: unknown, sent: URLSearchParams): string | undefined {
  for (const [key, value] of formFields(body)) {
    const got = sent.get(key);
    if (got === null) return `${key} was given and not sent`;
    if (got !== value) return `${key} was sent as ${got}, not ${value}`;
  }
  return undefined;
}

export const w1 = defineCriterion({
  id: "go-sdk/W1",
  area: "go-sdk",
  version: 4,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("internal/requestconfig/requestconfig.go", 199, "NewRequestConfig: the method, the URL with its query, and a JSON body with Content-Type application/json"),
    ref.stripe("stripe.go", undefined, "the backend sends the documented method and encoded params"),
  ],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no go SDK" };
    if (!ROLES.some((role) => ctx.role(role))) return { na: "the API has no operation bench can call (no list, get, create, update or delete)" };
    return true;
  },
  run: goRun(async (ctx) => {
    const model = ctx.spec();
    if (!model) return ctx.unknown("no spec bench can read for this subject, so there is nothing to compare the requests with");
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const seen = new Set<string>();
    const roles = ROLES.map((role) => ctx.role(role)).filter((role): role is RoleBinding => Boolean(role) && !seen.has(role!.opKey) && Boolean(seen.add(role!.opKey)));
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    let calls = 0;
    let falsyCount = 0;
    for (const role of roles) {
      const expected = role.spec;
      if (!expected) {
        problems.push(`go: ${role.opKey} is not an operation of the spec`);
        continue;
      }
      // A spec operation the subject binds no method for (a role bench built from the spec because the
      // subject's model lost the operation): there is nothing to call, and that is the failure.
      if (!goBindingFor(ctx.subject, role.opKey)) {
        problems.push(`go: the subject has no operation for ${role.opKey}, which the spec declares`);
        continue;
      }
      const args: Required<Pick<GoCallArgs, "path" | "query" | "headers" | "cookies">> & { body?: unknown } = structuredClone({
        path: role.args.path ?? {},
        query: role.args.query ?? {},
        headers: role.args.headers ?? {},
        cookies: role.args.cookies ?? {},
        ...(role.args.body !== undefined ? { body: role.args.body } : {}),
      });
      const falsy = new Map<string, 0 | false>();
      for (const param of expected.params) {
        if (param.in !== "query" || param.required || args.query[param.name] !== undefined) continue;
        const value = falsyFor(model, param);
        if (value !== undefined) {
          args.query[param.name] = value;
          falsy.set(param.name, value);
        }
      }
      const scripted = role.ok();
      let result: GoCallResult | undefined;
      // A falsy value the driver finds no field for in the method's params is left out and the call is
      // made again: whether a parameter can be given at all is T2's question, not this row's.
      for (let round = 0; round <= falsy.size; round += 1) {
        try {
          result = await goCall(ctx, ready, role.opKey, args, "call", { script: { steps: [{ match: role.match, respond: [scripted] }] } });
        } catch (error) {
          if (error instanceof WirekitError) break;
          return ctx.unknown(`the Go driver could not call ${role.opKey}: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200)}`, evidence);
        }
        const message = result.outcome.kind === "error" && !result.outcome.error.isSdkError ? result.outcome.error.message : undefined;
        const lost = message ? [...falsy.keys()].find((name) => message.includes(`query parameter ${name}`)) : undefined;
        if (!lost) break;
        evidence.push({ kind: "result", summary: `go ${role.opKey}: query ${lost}=${String(falsy.get(lost))} could not be given (${message!.slice(0, 120)})` });
        falsy.delete(lost);
        delete args.query[lost];
      }
      if (!result) continue;
      if (result.outcome.kind === "error" && !result.outcome.error.isSdkError) {
        evidence.push({ kind: "result", summary: `go ${role.opKey}: the driver could not make the call (${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 120)})` });
        continue;
      }
      const first = result.wire[0];
      if (!first) {
        problems.push(`go ${role.opKey}: the call sent no request`);
        continue;
      }
      calls += 1;
      const sentQuery = new URLSearchParams(first.request.query);
      for (const [name, value] of falsy) {
        falsyCount += 1;
        const sent = sentQuery.get(name);
        if (sent === null) problems.push(`go ${role.opKey}: query ${name}=${String(value)} was given and not sent`);
        else if (sent !== String(value)) problems.push(`go ${role.opKey}: query ${name}=${String(value)} was sent as ${name}=${sent}`);
      }
      if (args.body !== undefined && expected.body) {
        // The body is read in the media type the spec declares: a form-only operation (Stripe's
        // application/x-www-form-urlencoded) is compared field by field in bracket notation.
        const types = expected.body.contentTypes;
        const formOnly = types.includes("application/x-www-form-urlencoded") && !types.some((type) => /json/.test(type));
        if (formOnly) {
          const difference = formDifference(args.body, new URLSearchParams(bodyText(first.request)));
          if (difference) problems.push(`go ${role.opKey}: form body ${difference}`);
        } else {
          const sent = bodyJson(first.request);
          if (!sent.ok) problems.push(`go ${role.opKey}: the body is not JSON (${first.request.bodyBytes} bytes)`);
          else {
            const difference = bodyDifference(args.body, sent.value);
            if (difference) problems.push(`go ${role.opKey}: body ${difference}`);
          }
        }
      }
      if (result.outcome.kind === "error") problems.push(`go ${role.opKey}: a scripted ${scripted.status} came back as ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 100)}`);
      else if (role.role !== "list") {
        // The value as encoding/json writes it (the driver's first result), not its accessor wrapper.
        const difference = responseDifference(scripted.body && "json" in scripted.body ? scripted.body.json : undefined, result.probe.valueJson ?? null);
        if (difference) problems.push(`go ${role.opKey}: ${difference}`);
      }
      evidence.push({ kind: "wire", summary: `go ${role.opKey}: ${first.request.method} ${first.request.path}${first.request.query ? `?${first.request.query}` : ""}`.slice(0, 200) });
    }
    if (problems.length) return ctx.fail(`${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ""}`, [{ kind: "wire", summary: problems.slice(0, 8).join("; ").slice(0, 600) }, ...evidence]);
    if (calls === 0) return ctx.unknown("no call reached the recording server", evidence);
    return ctx.pass(`${calls} calls over ${roles.length} operations on go sent what the spec describes (${falsyCount} falsy query values among them) and returned the scripted response`, evidence);
  }),
  redFixtures: [
    {
      id: "json-as-text",
      describe: "request bodies are sent with Content-Type text/plain",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/internal/runtime/request.go", 'header.Set("Content-Type", body.contentType)', 'header.Set("Content-Type", "text/plain")', "send bodies as text/plain"));
      },
    },
  ],
});
