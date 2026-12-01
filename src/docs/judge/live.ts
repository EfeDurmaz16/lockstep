// The live judge (design PR 9 section 4.5, "Live"; stage E2). With --base-url, each example group bound to a
// GET operation sends its one documented request to the live API through the docs target, which is
// read-only: GET and HEAD, nothing else, whatever the page shows (decision 9).
//
// A 404 from a live API does not say by itself whether the route is gone or the example's id does not
// exist. learnNotFound asks the API twice (a random path, a random id on a documented collection route) and
// keeps the two answers as fingerprints. A 404 that looks like the missing-route answer is a removed route.
// One that looks like the missing-id answer, or an API that answers both the same, is checked once more on
// the parent route with the same ids: a parent that answers 2xx proves the ids exist, so the route is gone.
// Without a parent the 404 is not judged, and the report says why.
import { createHash, randomBytes } from "node:crypto";
import { nearestName } from "../names.js";
import type { Evidence } from "../../findings/types.js";
import type { ApiGraph, OperationNode } from "../../graph/types.js";
import { parseOperationKey, type OperationKey } from "../../match/key.js";
import type { SpecView } from "../../read/spec-view.js";
import type { Digest } from "../../source/document.js";
import type { JsonValue } from "../../source/json.js";
import type { ArtifactClaim } from "../../triangulate/claims.js";
import { bodyJson, bodyText, header, type Exchange } from "../../wirekit/exchange.js";
import { docValueToJson, type DocBlock, type DocsModel, type ExampleGroup, type Hole, type ResponseSample, type WireCall } from "../types.js";
import { notSentReason, type DocsTarget } from "./target.js";
import type { Judge, JudgeInput, Observation } from "./types.js";

export interface NotFoundFingerprint {
  status: number;
  contentType: string;
  bodyKeys: string[];
  bodyHash: Digest;
}

export interface LiveProfile {
  noRoute?: NotFoundFingerprint;
  noResource?: NotFoundFingerprint;
  /** Both probes answered, and differently. */
  distinguishable: boolean;
  probes: number;
}

/** At most this many groups are sent per run (design 4.5). */
export const LIVE_MAX_GROUPS = 200;

const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
const PARAM_SEGMENT = /^\{[^}]*\}$/;
/** A header an example writes when it authenticates. */
const AUTH_HEADER = /^(authorization|cookie|proxy-authorization)$|key|token|secret|auth|session/i;
const AUTH_QUERY = /key|token|secret|signature|auth|session/i;

const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

/** The fingerprint of a not-found answer. Path segments of the request are taken out of the body first, so an
 *  answer that echoes the id ("order abc not found") hashes the same for any id. */
export function fingerprintOf(exchange: Exchange): NotFoundFingerprint | undefined {
  const response = exchange.response;
  if (!response) return undefined;
  let text = bodyText(response);
  for (const segment of segmentsOf(exchange.request.path).sort((a, b) => b.length - a.length)) {
    if (segment.length < 3) continue;
    text = text.split(segment).join("<segment>");
    const decoded = safeDecode(segment);
    if (decoded !== segment) text = text.split(decoded).join("<segment>");
  }
  const parsed = bodyJson(response);
  const keys = parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value) ? Object.keys(parsed.value).sort() : [];
  const contentType = (header(response, "content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  return { status: response.status, contentType, bodyKeys: keys, bodyHash: `sha256:${createHash("sha256").update(text.trim()).digest("hex")}` };
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function sameFingerprint(a: NotFoundFingerprint | undefined, b: NotFoundFingerprint | undefined): boolean {
  return Boolean(a && b) && a!.status === b!.status && a!.contentType === b!.contentType && a!.bodyHash === b!.bodyHash && a!.bodyKeys.join("\n") === b!.bodyKeys.join("\n");
}

/** A not-found answer worth keeping as a fingerprint: a 4xx that is not about auth or rate. */
function notFoundLike(exchange: Exchange | { refused: string }): exchange is Exchange {
  if ("refused" in exchange || notSentReason(exchange) !== undefined || !exchange.response) return false;
  const status = exchange.response.status;
  return status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429;
}

interface SpecOps {
  get(key: OperationKey): OperationNode | undefined;
  gets: OperationNode[];
}

function specOps(graphs: readonly ApiGraph[] | undefined): SpecOps {
  const byKey = new Map<OperationKey, OperationNode>();
  for (const graph of graphs ?? []) for (const [key, node] of graph.operations) if (!byKey.has(key)) byKey.set(key, node);
  const gets = [...byKey.values()].filter((node) => node.route.method.toUpperCase() === "GET");
  return { get: (key) => byKey.get(key), gets };
}

/** True when the operation is called without a credential: no requirement, or an alternative that names none. */
function isPublic(node: OperationNode | undefined): boolean | undefined {
  if (!node) return undefined;
  const requirements = node.auth.requirements;
  return requirements.length === 0 || requirements.some((requirement) => requirement.schemes.length === 0);
}

/** The literal path prefix the API's routes share ("/v1"), for the random-path probe. */
function apiPrefix(model: DocsModel, spec: SpecView | undefined, ops: SpecOps): string {
  const base = spec?.basePaths.find((path) => path && path !== "/");
  if (base) return base.replace(/\/+$/, "");
  const paths = [...ops.gets.map((node) => node.route.path), ...model.groups.flatMap((group) => (group.operation ? [parseOperationKey(group.operation)?.path ?? ""] : []))];
  const counts = new Map<string, number>();
  for (const path of paths) {
    const first = segmentsOf(path)[0];
    if (first && !PARAM_SEGMENT.test(first)) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best && best[1] * 2 > paths.length ? `/${best[0]}` : "";
}

const probeToken = (): string => `lockstep-${randomBytes(6).toString("hex")}`;

/**
 * At most 2 GETs: a random path under the API prefix, and a random id on a documented collection route
 * (a GET whose last segment is the one parameter, bound by the model first, else the spec's first).
 */
export async function learnNotFound(target: DocsTarget, model: DocsModel, spec?: SpecView, graphs?: readonly ApiGraph[]): Promise<LiveProfile> {
  const ops = specOps(graphs);
  const profile: LiveProfile = { distinguishable: false, probes: 0 };
  const prefix = apiPrefix(model, spec, ops);

  let randomPath = `${prefix}/${probeToken()}/${probeToken()}`;
  for (let tries = 0; spec && spec.match("GET", randomPath).kind === "match" && tries < 3; tries += 1) randomPath = `${prefix}/${probeToken()}/${probeToken()}/${probeToken()}`;
  const noRoute = await target.probe(randomPath, { credential: target.credentialed });
  profile.probes += 1;
  if (notFoundLike(noRoute)) profile.noRoute = fingerprintOf(noRoute);

  const bound = new Set(model.groups.flatMap((group) => (group.operation ? [group.operation] : [])));
  const collection = (node: OperationNode): boolean => {
    const parts = segmentsOf(node.route.path);
    return parts.length >= 2 && PARAM_SEGMENT.test(parts[parts.length - 1]!) && parts.slice(0, -1).every((part) => !PARAM_SEGMENT.test(part));
  };
  const item = ops.gets.find((node) => bound.has(node.key) && collection(node)) ?? ops.gets.find(collection) ?? undefined;
  const itemPath = item
    ? item.route.path.replace(/\{[^}]*\}$/, probeToken())
    : // No spec: a documented GET path whose last segment looks like an id.
      model.groups.flatMap((group) => (group.operation ? [parseOperationKey(group.operation)] : [])).find((key) => key && key.method === "GET" && PARAM_SEGMENT.test(segmentsOf(key.path).at(-1) ?? ""))?.path.replace(/\{[^}]*\}$/, probeToken());
  if (itemPath) {
    const path = prefix && !itemPath.startsWith(`${prefix}/`) && spec?.basePaths.includes(prefix) ? `${prefix}${itemPath}` : itemPath;
    const noResource = await target.probe(path, { credential: target.credentialed && isPublic(item) !== true });
    profile.probes += 1;
    if (notFoundLike(noResource)) profile.noResource = fingerprintOf(noResource);
  }
  profile.distinguishable = Boolean(profile.noRoute && profile.noResource) && !sameFingerprint(profile.noRoute, profile.noResource);
  return profile;
}

/* ------------------------------------------------------------------ response shape */

export interface MissingField {
  /** Dotted, with "[]" for the first element of an array: "data[].status". */
  path: string;
  /** The live name that stands where the sample's field was, when one is close or is the only one left. */
  nearest?: string;
}

/** Fields the sample shows that the live body does not have, at the same path; arrays compared on their first element. */
export function missingFields(sample: JsonValue, live: unknown, at = ""): MissingField[] {
  if (Array.isArray(sample)) {
    if (!Array.isArray(live) || sample.length === 0 || live.length === 0) return [];
    return missingFields(sample[0]!, live[0], `${at}[]`);
  }
  if (!sample || typeof sample !== "object" || !live || typeof live !== "object" || Array.isArray(live)) return [];
  const liveKeys = Object.keys(live);
  const unclaimed = liveKeys.filter((key) => !Object.hasOwn(sample, key));
  const out: MissingField[] = [];
  for (const [key, value] of Object.entries(sample)) {
    const path = at ? `${at}.${key}` : key;
    if (!Object.hasOwn(live, key)) {
      const nearest = nearestName(key, unclaimed) ?? (unclaimed.length === 1 ? unclaimed[0] : undefined);
      out.push({ path, ...(nearest ? { nearest: at ? `${at}.${nearest}` : nearest } : {}) });
      continue;
    }
    out.push(...missingFields(value, (live as Record<string, unknown>)[key], path));
  }
  return out;
}

/** Every field path the sample shows, for the api claims. */
function fieldPaths(sample: JsonValue, at = ""): string[] {
  if (Array.isArray(sample)) return sample.length ? fieldPaths(sample[0]!, `${at}[]`) : [];
  if (!sample || typeof sample !== "object") return [];
  return Object.entries(sample).flatMap(([key, value]) => {
    const path = at ? `${at}.${key}` : key;
    return [path, ...fieldPaths(value, path)];
  });
}

/* ------------------------------------------------------------------ the judge */

export interface LiveOptions {
  /** Default LIVE_MAX_GROUPS. */
  maxGroups?: number;
}

function wireCallOf(block: DocBlock): WireCall | undefined {
  return block.lowered.find((lowered): lowered is WireCall => lowered.kind === "wire");
}

function responseSamples(group: ExampleGroup): Array<{ block: DocBlock; sample: ResponseSample }> {
  return group.responses.flatMap((block) =>
    block.lowered.filter((lowered): lowered is ResponseSample => lowered.kind === "response" && (lowered.status === undefined || (lowered.status >= 200 && lowered.status < 300))).map((sample) => ({ block, sample })),
  );
}

/** The example authenticates: an auth-looking header or query key, or a credential hole. */
function showsAuth(block: DocBlock, call: WireCall): boolean {
  return call.headers.some(([name]) => AUTH_HEADER.test(name)) || call.query.some(([name]) => AUTH_QUERY.test(name)) || block.holes.some((hole) => hole.kind === "credential");
}

/** The value of a hole from --set, by its name or its raw text. */
function setValue(hole: Hole, set: Readonly<Record<string, string>>): string | undefined {
  if (hole.name !== undefined && Object.hasOwn(set, hole.name)) return set[hole.name];
  return Object.hasOwn(set, hole.raw) ? set[hole.raw] : undefined;
}

/** The first record of a list answer: the body itself when it is an array, else its first array field (data, items, results). */
function firstRecord(body: unknown): Record<string, unknown> | undefined {
  const list = Array.isArray(body) ? body : body && typeof body === "object" ? Object.values(body).find(Array.isArray) : undefined;
  const first = list?.[0];
  return first && typeof first === "object" && !Array.isArray(first) ? (first as Record<string, unknown>) : undefined;
}

function evidenceOf(target: DocsTarget, exchange: Exchange, note?: string): Evidence {
  const status = exchange.response?.status;
  const line = `${exchange.request.method} ${exchange.request.path}${exchange.request.query ? `?${exchange.request.query}` : ""} -> ${status ?? "no answer"}`;
  return { class: "executed-wire", source: "api", file: target.baseUrl, exchange: exchange.seq, excerpt: (note ? `${line}; ${note}` : line).slice(0, 240) };
}

const toPath = (template: readonly string[]): string => `/${template.join("/")}`;

/**
 * Sends the documented GETs and judges what the live API says. Each judged exchange also yields claims with
 * artifact "api": the operation exists or not, auth required or none, and each response field shown.
 */
export async function judgeLive(input: JudgeInput, options: LiveOptions = {}): Promise<Observation> {
  const observation: Observation = { judge: "live", judged: [], notJudged: [], issues: [], claims: [] };
  const target = input.target;
  if (!target || target.kind !== "live") return observation;
  const ops = specOps(input.spec?.graphs);
  const maxGroups = options.maxGroups ?? LIVE_MAX_GROUPS;
  const profile = await learnNotFound(target, input.model, input.spec?.view, input.spec?.graphs);
  const harvested = new Map<string, string | undefined>();
  const claim = (operation: OperationKey, aspect: ArtifactClaim["aspect"], value: ArtifactClaim["value"], evidence: Evidence, name?: string): void => {
    observation.claims.push({ artifact: "api", operation, aspect, ...(name !== undefined ? { name } : {}), value, evidenceClass: "executed-wire", evidence, lineage: "api" });
  };
  const notJudged = (block: string, reason: Observation["notJudged"][number]["reason"], detail: string): void => {
    observation.notJudged.push({ block, reason, detail });
  };

  /** One GET of a path the spec declares, with a credential when the operation needs one. */
  const sendPath = async (path: string, node: OperationNode | undefined): Promise<Exchange | undefined> => {
    const call: WireCall = { kind: "wire", method: "GET", path, query: [], headers: [["accept", { t: "lit", v: "application/json" }]], via: "probe", span: { start: 0, end: 0 } };
    const sent = await target.send(call, { fill: () => undefined, dropCredentials: isPublic(node) === true });
    return "refused" in sent || notSentReason(sent) !== undefined ? undefined : sent;
  };

  /** An id from the first record of the documented list GET one level up, by the hole's parameter name or "id". */
  const harvest = async (listPath: string, param: string): Promise<string | undefined> => {
    const cacheKey = `${listPath}\n${param}`;
    if (harvested.has(cacheKey)) return harvested.get(cacheKey);
    let value: string | undefined;
    const node = ops.gets.find((op) => op.route.path === listPath);
    if (node) {
      const answer = await sendPath(listPath, node);
      const parsed = answer?.response && answer.response.status < 300 ? bodyJson(answer.response) : { ok: false as const };
      const record = parsed.ok ? firstRecord(parsed.value) : undefined;
      const raw = record?.[param] ?? record?.id;
      if (typeof raw === "string" || typeof raw === "number") value = String(raw);
    }
    harvested.set(cacheKey, value);
    return value;
  };

  let sentGroups = 0;
  for (const group of input.model.groups) {
    if (!group.operation || !group.canGate) continue;
    const key = parseOperationKey(group.operation);
    if (!key || !READ_METHODS.has(key.method)) continue;
    const block = group.requests.find((candidate) => candidate.hostClass === "api" && wireCallOf(candidate)) ?? group.requests.find((candidate) => wireCallOf(candidate));
    const call = block ? wireCallOf(block) : undefined;
    if (!block || !call) continue;
    if (block.contract.check === "skip") {
      notJudged(block.id, "skipped-by-contract", "the fence asks not to be checked");
      continue;
    }
    if (!READ_METHODS.has(call.method.toUpperCase())) {
      notJudged(block.id, "not-executed", `${call.method.toUpperCase()} is never sent to a live API`);
      continue;
    }
    if (sentGroups >= maxGroups) {
      notJudged(block.id, "not-executed", `the run sends at most ${maxGroups} documented requests to a live API`);
      continue;
    }
    const node = ops.get(group.operation);
    const template = segmentsOf(node?.route.path ?? key.path);

    // Fill holes: --set values; an id harvested from the documented list one level up; a credential hole
    // gets a stand-in value because the example's own credential is never sent.
    const values = new Map<number, JsonValue>();
    let missing: string | undefined;
    const pathSegments = segmentsOf(call.path.split("?")[0]!);
    const offset = pathSegments.length - template.length;
    for (const [index, hole] of block.holes.entries()) {
      const given = setValue(hole, input.set);
      if (given !== undefined) {
        values.set(index, given);
        continue;
      }
      if (hole.kind === "credential") {
        values.set(index, "lockstep-credential-placeholder");
        continue;
      }
      const at = pathSegments.findIndex((segment) => segment.includes(hole.raw));
      if (at < 0) continue;
      const templateAt = at - offset;
      const param = templateAt >= 0 ? template[templateAt] : undefined;
      if (!param || !PARAM_SEGMENT.test(param)) continue;
      const id = await harvest(toPath(template.slice(0, templateAt)), param.slice(1, -1));
      if (id === undefined) {
        missing = `no id for ${hole.raw}: no --set value and no record in the documented list`;
        break;
      }
      values.set(index, id);
    }
    if (missing) {
      notJudged(block.id, "not-executed", missing);
      continue;
    }

    const exampleAuth = showsAuth(block, call);
    const specPublic = isPublic(node);
    const withCredential = exampleAuth || specPublic === false;
    sentGroups += 1;
    const sent = await target.send(call, { fill: (hole) => values.get(hole), holes: block.holes, dropCredentials: !withCredential });
    if ("refused" in sent) {
      notJudged(block.id, "not-executed", sent.refused);
      continue;
    }
    const reason = notSentReason(sent);
    if (reason !== undefined || !sent.response) {
      notJudged(block.id, "not-executed", `not sent: ${reason ?? "no answer"}`);
      continue;
    }
    const status = sent.response.status;
    const evidence = evidenceOf(target, sent);

    if (status === 404) {
      const seen = fingerprintOf(sent);
      const likeRoute = sameFingerprint(seen, profile.noRoute);
      const likeResource = sameFingerprint(seen, profile.noResource);
      if (likeRoute && !likeResource && profile.distinguishable) {
        observation.judged.push(block.id);
        observation.issues.push({ kind: "route-gone-live", blocks: [block.id], operation: group.operation, found: "404, the answer this API gives for a route it does not have", expected: `${key.method} ${key.path} answers`, evidence: [evidence], severity: "high" });
        claim(group.operation, "operation", false, evidence);
        continue;
      }
      // The parent route with the same ids: a 2xx there proves the ids exist, so this route is the one missing.
      const parent = parentOf(node, ops);
      if (parent) {
        const depth = segmentsOf(parent.route.path).length;
        const concrete = segmentsOf(sent.request.path).slice(0, offset + depth);
        const answer = await sendPath(toPath(concrete), parent);
        const parentStatus = answer?.response?.status;
        if (parentStatus !== undefined && parentStatus >= 200 && parentStatus < 300) {
          const both = evidenceOf(target, answer!, "the parent route with the same ids answered, so the ids exist");
          observation.judged.push(block.id);
          observation.issues.push({ kind: "route-gone-live", blocks: [block.id], operation: group.operation, found: `404, while ${parent.key} with the same ids answers ${parentStatus}`, expected: `${key.method} ${key.path} answers`, evidence: [evidence, both], severity: "high" });
          claim(group.operation, "operation", false, evidence);
          continue;
        }
        if (parentStatus === 404) {
          notJudged(block.id, "not-executed", "the id does not exist: the parent route answers 404 for it too; route accepted");
          continue;
        }
      }
      if (!profile.distinguishable) notJudged(block.id, "not-executed", "this API answers the same 404 for a missing route and a missing id");
      else if (likeResource) notJudged(block.id, "not-executed", "the id does not exist; route accepted");
      else notJudged(block.id, "not-executed", "a 404 unlike both the missing-route and the missing-id answers of this API");
      continue;
    }

    if (status === 401 || status === 403) {
      if (!withCredential) {
        observation.judged.push(block.id);
        observation.issues.push({ kind: "auth-live", blocks: [block.id], operation: group.operation, found: `${status} without a credential`, expected: "the documented request works without a credential", evidence: [evidence], severity: "high" });
        claim(group.operation, "auth", "required", evidence);
      } else {
        notJudged(block.id, "not-executed", target.credentialed ? `auth rejected (${status}); not counted as drift` : `auth rejected (${status}): no credential was given (set LOCKSTEP_TOKEN); not counted as drift`);
      }
      continue;
    }

    if (status >= 200 && status < 300) {
      observation.judged.push(block.id);
      claim(group.operation, "operation", true, evidence);
      if (!withCredential) claim(group.operation, "auth", "none", evidence);
      const parsed = key.method === "HEAD" ? { ok: false as const } : bodyJson(sent.response);
      if (!parsed.ok) continue;
      for (const { block: sampleBlock, sample } of responseSamples(group)) {
        const shown = docValueToJson(sample.value, () => "<hole>");
        if (shown === undefined) continue;
        const missingHere = missingFields(shown, parsed.value);
        const gone = new Set(missingHere.map((field) => field.path));
        for (const path of fieldPaths(shown)) {
          if ([...gone].some((missingPath) => path === missingPath || path.startsWith(`${missingPath}.`) || path.startsWith(`${missingPath}[]`))) continue;
          claim(group.operation, "response-field", true, evidence, path);
        }
        for (const field of missingHere) {
          claim(group.operation, "response-field", false, evidence, field.path);
          observation.issues.push({
            kind: "response-field-live",
            blocks: [sampleBlock.id, block.id],
            operation: group.operation,
            found: field.nearest ? `the live answer has ${field.nearest}, not ${field.path}` : `the live answer has no ${field.path}`,
            expected: field.path,
            evidence: [evidence],
            severity: "high",
          });
        }
      }
      continue;
    }

    if (status >= 400 && status < 500 && status !== 429) {
      observation.judged.push(block.id);
      claim(group.operation, "operation", true, evidence);
      observation.issues.push({ kind: "execution-rejected", blocks: [block.id], operation: group.operation, found: String(status), expected: "a 2xx", evidence: [evidenceOf(target, sent, bodyText(sent.response).replace(/\s+/g, " ").slice(0, 160))], severity: "high" });
      continue;
    }
    if (status >= 300 && status < 400) {
      notJudged(block.id, "not-executed", `redirected (${status}); not counted as drift`);
      continue;
    }
    notJudged(block.id, "not-executed", `the API answered ${status}; not counted as drift`);
  }
  return observation;
}

/** The deepest documented GET whose template is a strict prefix of this one and holds at least one parameter. */
function parentOf(node: OperationNode | undefined, ops: SpecOps): OperationNode | undefined {
  if (!node) return undefined;
  const own = segmentsOf(node.route.path);
  let best: OperationNode | undefined;
  for (const candidate of ops.gets) {
    const parts = segmentsOf(candidate.route.path);
    if (parts.length >= own.length || !parts.some((part) => PARAM_SEGMENT.test(part))) continue;
    const prefix = parts.every((part, index) => (PARAM_SEGMENT.test(part) ? PARAM_SEGMENT.test(own[index]!) : part === own[index]));
    if (prefix && (!best || parts.length > segmentsOf(best.route.path).length)) best = candidate;
  }
  return best;
}

export const liveJudge: Judge = { id: "live", run: (input) => judgeLive(input) };

