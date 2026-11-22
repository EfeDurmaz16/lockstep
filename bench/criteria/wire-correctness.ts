// W1 for the three SDK areas: every call sends the request the spec describes. The spec here is
// bench's own reading of the spec file (bench/core/spec.ts), never the subject's model, so a
// generator that misreads the spec cannot pass by agreeing with itself.
//
// For each role the API has (list, get, create, update, delete) the SDK is called through the
// wirekit host with the role's arguments plus every optional scalar query parameter set to its falsy
// value (0, false) where the schema allows it. The recorded request must carry the spec's method and
// path (the run context checks that on every call), each falsy query value as "0" or "false", a body
// that is the caller's JSON with a declared content type, and the call must return the scripted 2xx
// response as a value whose scalar fields match it.
import { bodyJson, bodyText, WirekitError, type CallArgs, type WorkerTarget } from "../../src/wirekit/index.js";
import { defineCriterion, type Criterion, type ExemplarRef, type RedFixture, type RunContext } from "../core/criterion.js";
import type { RoleBinding, RoleName } from "../core/roles.js";
import { deref, type SpecModel, type SpecOperation } from "../core/spec.js";
import type { EvidenceRef, OwnerPr, SurfaceArea } from "../core/types.js";

const ROLES: readonly RoleName[] = ["list", "get", "create", "update", "delete"];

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

interface Checked {
  problems: string[];
  calls: number;
  falsy: number;
}

async function checkTarget(ctx: RunContext, target: WorkerTarget, model: SpecModel, roles: RoleBinding[], evidence: EvidenceRef[]): Promise<Checked | string> {
  let worker;
  try {
    worker = await ctx.worker(target);
  } catch (error) {
    return error instanceof Error ? error.message.split("\n")[0]! : String(error);
  }
  const out: Checked = { problems: [], calls: 0, falsy: 0 };
  for (const role of roles) {
    const expected = role.spec;
    if (!expected) {
      out.problems.push(`${target}: ${role.opKey} is not an operation of the spec`);
      continue;
    }
    const args: CallArgs = structuredClone({ path: role.args.path, query: role.args.query, headers: role.args.headers, cookies: role.args.cookies, ...(role.args.body !== undefined ? { body: role.args.body } : {}) });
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
    let result;
    try {
      result = await worker.call(role.opKey, args, "call", { script: { steps: [{ match: role.match, respond: [scripted] }] } });
    } catch (error) {
      // A spec operation the subject does not serve is recorded by the run context (and fails the
      // criterion there); any other refusal is the host's, and says nothing about the wire.
      if (error instanceof WirekitError && error.code === "unknown-op") continue;
      throw error;
    }
    if (result.outcome.kind === "error" && !result.outcome.error.isSdkError) {
      evidence.push({ kind: "result", summary: `${target} ${role.opKey}: the host could not make the call (${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 120)})` });
      continue;
    }
    const first = result.wire[0];
    if (!first) {
      out.problems.push(`${target} ${role.opKey}: the call sent no request`);
      continue;
    }
    out.calls += 1;
    const sentQuery = new URLSearchParams(first.request.query);
    for (const [name, value] of falsy) {
      out.falsy += 1;
      const sent = sentQuery.get(name);
      if (sent === null) out.problems.push(`${target} ${role.opKey}: query ${name}=${String(value)} was given and not sent`);
      else if (sent !== String(value)) out.problems.push(`${target} ${role.opKey}: query ${name}=${String(value)} was sent as ${name}=${sent}`);
    }
    if (args.body !== undefined && expected.body) {
      // The body is read in the media type the spec declares: a form-only operation (Stripe's
      // application/x-www-form-urlencoded) is compared field by field in bracket notation.
      const types = expected.body.contentTypes;
      const formOnly = types.includes("application/x-www-form-urlencoded") && !types.some((type) => /json/.test(type));
      if (formOnly) {
        const sent = new URLSearchParams(bodyText(first.request));
        const difference = formDifference(args.body, sent);
        if (difference) out.problems.push(`${target} ${role.opKey}: form body ${difference}`);
      } else {
        const sent = bodyJson(first.request);
        if (!sent.ok) out.problems.push(`${target} ${role.opKey}: the body is not JSON (${first.request.bodyBytes} bytes)`);
        else {
          const difference = bodyDifference(args.body, sent.value);
          if (difference) out.problems.push(`${target} ${role.opKey}: body ${difference}`);
        }
      }
    }
    if (result.outcome.kind === "error") out.problems.push(`${target} ${role.opKey}: a scripted ${scripted.status} came back as ${result.outcome.error.className}: ${result.outcome.error.message.slice(0, 100)}`);
    else if (role.role !== "list") {
      const difference = responseDifference(scripted.body && "json" in scripted.body ? scripted.body.json : undefined, result.outcome.value);
      if (difference) out.problems.push(`${target} ${role.opKey}: ${difference}`);
    }
    evidence.push({ kind: "wire", summary: `${target} ${role.opKey}: ${first.request.method} ${first.request.path}${first.request.query ? `?${first.request.query}` : ""}`.slice(0, 200) });
  }
  return out;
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

export function wireCorrectness(options: {
  area: SurfaceArea;
  owner: OwnerPr;
  targets: readonly WorkerTarget[];
  exemplarRefs: ExemplarRef[];
  redFixtures: RedFixture[];
}): Criterion {
  const surface = options.targets[0]!;
  return defineCriterion({
    id: `${options.area}/W1`,
    area: options.area,
    // v2: a body the spec declares only as application/x-www-form-urlencoded is read as a form, field
    // by field in bracket notation; v1 asked every body to be JSON (the gold control on stripe-node).
    version: 2,
    owner: options.owner,
    mode: "machine",
    buyerFirst: false,
    tier: "stage",
    subjectKinds: ["kit", "exemplar"],
    exemplarRefs: options.exemplarRefs,
    applies(ctx) {
      if (!ctx.has(surface)) return { na: `the subject has no ${surface} SDK` };
      if (!ROLES.some((role) => ctx.role(role))) return { na: "the API has no operation bench can call (no list, get, create, update or delete)" };
      return true;
    },
    async run(ctx) {
      const model = ctx.spec();
      if (!model) return ctx.unknown("no spec bench can read for this subject, so there is nothing to compare the requests with");
      const seen = new Set<string>();
      const roles = ROLES.map((role) => ctx.role(role)).filter((role): role is RoleBinding => Boolean(role) && !seen.has(role!.opKey) && Boolean(seen.add(role!.opKey)));
      const evidence: EvidenceRef[] = [];
      const problems: string[] = [];
      let calls = 0;
      let falsy = 0;
      for (const target of options.targets) {
        const checked = await checkTarget(ctx, target, model, roles, evidence);
        if (typeof checked === "string") {
          if (/toolchain-missing/.test(checked)) return ctx.unknown(checked, evidence);
          return ctx.unknown(`the ${target} host did not start: ${checked}`, evidence);
        }
        problems.push(...checked.problems);
        calls += checked.calls;
        falsy += checked.falsy;
      }
      if (problems.length) return ctx.fail(`${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ""}`, [{ kind: "wire", summary: problems.slice(0, 8).join("; ").slice(0, 600) }, ...evidence]);
      if (calls === 0) return ctx.unknown("no call reached the recording server", evidence);
      return ctx.pass(`${calls} calls over ${roles.length} operations on ${options.targets.join(", ")} sent what the spec describes (${falsy} falsy query values among them) and returned the scripted response`, evidence);
    },
    redFixtures: options.redFixtures,
  });
}
