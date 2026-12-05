import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { officialPolarRoutes } from "../../src/adapt.js";
import { jsonEqual } from "../../src/normalize.js";
import { polarToken } from "./polar-token.js";
import { firstId, firstSlug, POLAR_SAFE_LISTS_EXPANDED, polarGet, type PolarListTarget, type PolarProbe } from "./polar-live.js";
import { specView } from "../../test/helpers/kit-gen.js";
import type { Schema } from "../../src/ir.js";
import { specWireFindings, type SpecWireFinding } from "../../src/spec-wire.js";

export const POLAR_OFFICIAL_PY = {
  package: "polar-sdk",
  version: "1.0.0a17",
  importPath: "polar.v2026_04",
  apiVersion: "2026-04",
  environment: "sandbox",
  requiresPython: "3.11+",
} as const;

export interface OfficialPolarPyNs {
  resource: string;
  list?: string;
  get?: string;
}

/** Regenerated from experiments/adapt/registry.json via path+verb. */
export const POLAR_OFFICIAL_PY_ROUTES: Record<string, OfficialPolarPyNs> = officialPolarRoutes("polar-sdk", "py");

export interface PolarPythonCompareRow {
  id: string;
  http: PolarProbe;
  sdkOk: boolean;
  match: boolean;
  layer?: "value" | "adapter" | "environment";
  cause?: string;
  dropped?: string[];
  extra?: string[];
  wireMethod?: string;
  wireHasPolarVersion?: boolean;
  class?: "match" | "spec-lag" | "sdk-defaults" | "adapter" | "environment" | "sdk-bug";
}

export interface PolarPythonCompareResult {
  package: typeof POLAR_OFFICIAL_PY;
  python?: string;
  rows: PolarPythonCompareRow[];
  matched: number;
  compared: number;
  specLagFields?: string[];
}

interface PyStep {
  id: string;
  resource: string;
  method: string;
  positional?: string[];
  kwargs?: Record<string, unknown>;
}

interface PyRow {
  id: string;
  ok: boolean;
  value?: unknown;
  error?: string;
  wire?: Array<{ method?: string; requestHeaders?: Record<string, string> }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function polarOrganizationSchema(cwd = process.cwd()): Schema {
  const path = resolve(cwd, "test/fixtures/polar-organization.yaml");
  const ir = specView(path, readFileSync(path, "utf8"));
  const schema = ir.schemas.Organization;
  if (!schema) throw new Error("Polar Organization schema missing from test/fixtures/polar-organization.yaml");
  return schema;
}

export function specLagFields(findings: SpecWireFinding[]): string[] {
  return [...new Set(findings.filter((item) => item.kind === "extra_field").map((item) => item.path.split(".").at(-1) ?? item.path))];
}

function firstOrganization(body: unknown): unknown {
  if (isRecord(body) && Array.isArray(body.items)) return body.items[0];
  if (isRecord(body) && typeof body.id === "string") return body;
  return undefined;
}

function keyDiff(expected: unknown, observed: unknown, path = "$"): { dropped: string[]; extra: string[] } {
  const dropped: string[] = [];
  const extra: string[] = [];
  if (isRecord(expected) && isRecord(observed)) {
    for (const key of Object.keys(expected)) {
      if (!(key in observed)) dropped.push(`${path}.${key}`);
      else {
        const nested = keyDiff(expected[key], observed[key], `${path}.${key}`);
        dropped.push(...nested.dropped);
        extra.push(...nested.extra);
      }
    }
    for (const key of Object.keys(observed)) {
      if (!(key in expected)) extra.push(`${path}.${key}`);
    }
  }
  if (Array.isArray(expected) && Array.isArray(observed) && expected[0] && observed[0]) {
    const nested = keyDiff(expected[0], observed[0], `${path}[0]`);
    dropped.push(...nested.dropped);
    extra.push(...nested.extra);
  }
  return { dropped, extra };
}

function leafName(path: string): string {
  return path.split(".").at(-1) ?? path;
}

function classifyPythonDiff(
  dropped: string[],
  extra: string[],
  specExtras: Set<string>,
): PolarPythonCompareRow["class"] {
  const undocumented = dropped.filter((path) => specExtras.has(leafName(path)));
  if (undocumented.length) return "spec-lag";
  if (extra.length && !dropped.length) return "sdk-defaults";
  if (dropped.length) return "sdk-bug";
  return extra.length ? "sdk-defaults" : "sdk-bug";
}

function fieldDiff(expected: unknown, observed: unknown, path = "$"): string | undefined {
  if (jsonEqual(expected, observed)) return undefined;
  if (isRecord(expected) && isRecord(observed)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(observed)]);
    for (const key of keys) {
      if (!(key in observed)) return `${path}.${key}: missing on official Python`;
      if (!(key in expected)) return `${path}.${key}: extra on official Python`;
      const nested = fieldDiff(expected[key], observed[key], `${path}.${key}`);
      if (nested) return nested;
    }
  }
  if (Array.isArray(expected) && Array.isArray(observed)) {
    if (expected.length !== observed.length) return `${path}: length ${expected.length} vs ${observed.length}`;
    for (let i = 0; i < expected.length; i += 1) {
      const nested = fieldDiff(expected[i], observed[i], `${path}[${i}]`);
      if (nested) return nested;
    }
  }
  return `${path}: HTTP and official Python values differ`;
}

export function polarPreviewPythonPath(cwd = process.cwd()): string | undefined {
  const named = process.env.POLAR_PYTHON;
  const candidates = [
    named,
    "/tmp/lockstep-polar-py311/bin/python",
    resolve(cwd, "experiments/polar/.venv/bin/python"),
  ].filter((value): value is string => Boolean(value));
  return candidates.find((path) => existsSync(path));
}

export function stepsForPolarPython(targets: PolarListTarget[], captured: Record<string, string>): PyStep[] {
  const steps: PyStep[] = [];
  for (const target of targets) {
    const list = POLAR_OFFICIAL_PY_ROUTES[target.id];
    if (!list?.list) continue;
    steps.push({ id: target.id, resource: list.resource, method: list.list, kwargs: { limit: 5 } });
    if (!target.retrieve) continue;
    const id = captured[target.id];
    const get = POLAR_OFFICIAL_PY_ROUTES[target.retrieve.id];
    if (!id || !get?.get) continue;
    steps.push({ id: target.retrieve.id, resource: get.resource, method: get.get, positional: [id] });
  }
  return steps;
}

function runPreviewPython(python: string, runner: string, steps: PyStep[], token: string): Promise<{ python: string; rows: PyRow[] }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(python, [runner], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        LOCKSTEP_TOKEN: token,
        POLAR_ACCESS_TOKEN: token,
        POLAR_ENVIRONMENT: "sandbox",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `polar preview python exited ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as { version?: string; rows: PyRow[] };
        resolvePromise({ python: parsed.version ?? POLAR_OFFICIAL_PY.version, rows: parsed.rows });
      } catch {
        reject(new Error("polar preview python returned invalid JSON"));
      }
    });
    child.stdin.write(JSON.stringify(steps));
    child.stdin.end();
  });
}

export async function comparePolarPython(limit = 5, cwd = process.cwd()): Promise<PolarPythonCompareResult> {
  const token = polarToken();
  if (!token) throw new Error("missing LOCKSTEP_TOKEN / POLAR_ACCESS_TOKEN");
  const python = polarPreviewPythonPath(cwd);
  if (!python) {
    return {
      package: POLAR_OFFICIAL_PY,
      rows: [
        {
          id: "environment",
          http: { host: "sandbox-api.polar.sh", path: "/", status: 0, ok: false, keys: [] },
          sdkOk: false,
          match: false,
          layer: "environment",
          cause: "Python 3.11+ with polar-sdk==1.0.0a17 is not installed. Set POLAR_PYTHON.",
          class: "environment",
        },
      ],
      matched: 0,
      compared: 0,
    };
  }
  const versionHeaders = { "Polar-Version": POLAR_OFFICIAL_PY.apiVersion };
  const targets = POLAR_SAFE_LISTS_EXPANDED.slice(0, Math.max(1, limit));
  const captured: Record<string, string> = {};
  const httpById = new Map<string, { probe: PolarProbe; body: unknown }>();
  for (const target of targets) {
    const http = await polarGet(target.path, token, versionHeaders);
    httpById.set(target.id, { probe: { ...http.probe, id: target.id }, body: http.body });
    const id = firstId(http.body);
    if (id) captured[target.id] = id;
    if (!http.probe.ok || !target.retrieve || !id) continue;
    const retrieve = await polarGet(target.retrieve.path(id), token, versionHeaders);
    httpById.set(target.retrieve.id, {
      probe: { ...retrieve.probe, id: target.retrieve.id, path: target.retrieve.path("{id}"), capturedId: true },
      body: retrieve.body,
    });
  }
  const orgWire =
    firstOrganization(httpById.get("organizations:list")?.body) ??
    firstOrganization(httpById.get("organizations:get")?.body);
  const namedLag = orgWire ? specLagFields(specWireFindings(polarOrganizationSchema(cwd), orgWire)) : [];
  const specExtras = new Set(namedLag);
  const steps = stepsForPolarPython(targets, captured);
  const runner = resolve(cwd, "experiments/polar/preview_runner.py");
  const py = await runPreviewPython(python, runner, steps, token);
  const byId = new Map(py.rows.map((row) => [row.id, row]));
  const rows: PolarPythonCompareRow[] = [];
  for (const step of steps) {
    const http = httpById.get(step.id);
    const sdk = byId.get(step.id);
    if (!http || !sdk) continue;
    const match = sdk.ok && jsonEqual(http.body, sdk.value);
    const keys = http.body !== undefined && sdk.value !== undefined ? keyDiff(http.body, sdk.value) : { dropped: [], extra: [] };
    let layer: PolarPythonCompareRow["layer"];
    let cause: string | undefined;
    let classified: PolarPythonCompareRow["class"] = match ? "match" : undefined;
    if (!sdk.ok) {
      layer = "adapter";
      cause = sdk.error;
      classified = "adapter";
    } else if (!match) {
      layer = "value";
      cause = fieldDiff(http.body, sdk.value);
      classified = classifyPythonDiff(keys.dropped, keys.extra, specExtras);
    }
    const wire = sdk.wire?.[0];
    rows.push({
      id: step.id,
      http: http.probe,
      sdkOk: sdk.ok,
      match,
      layer: match ? undefined : layer,
      cause,
      dropped: keys.dropped.slice(0, 12),
      extra: keys.extra.slice(0, 12),
      wireMethod: wire?.method,
      wireHasPolarVersion: Boolean(wire?.requestHeaders?.["polar-version"]),
      class: classified,
    });
  }

  const slug = firstSlug(httpById.get("organizations:list")?.body);
  const extraSteps: PyStep[] = [{ id: "organizations:list:limit1", resource: "organizations", method: "list", kwargs: { limit: 1 } }];
  if (slug) extraSteps.push({ id: "organizations:list:slug", resource: "organizations", method: "list", kwargs: { limit: 5, slug } });
  extraSteps.push({
    id: "organizations:get:missing",
    resource: "organizations",
    method: "get",
    positional: ["00000000-0000-4000-8000-000000000000"],
  });
  const extraHttp = new Map<string, { probe: PolarProbe; body: unknown }>();
  extraHttp.set(
    "organizations:list:limit1",
    await polarGet("/v1/organizations/?limit=1", token, versionHeaders).then((http) => ({
      probe: { ...http.probe, id: "organizations:list:limit1" },
      body: http.body,
    })),
  );
  if (slug) {
    extraHttp.set(
      "organizations:list:slug",
      await polarGet(`/v1/organizations/?limit=5&slug=${encodeURIComponent(slug)}`, token, versionHeaders).then((http) => ({
        probe: { ...http.probe, id: "organizations:list:slug", path: "/v1/organizations/?limit=5&slug={slug}" },
        body: http.body,
      })),
    );
  }
  extraHttp.set(
    "organizations:get:missing",
    await polarGet("/v1/organizations/00000000-0000-4000-8000-000000000000", token, versionHeaders).then((http) => ({
      probe: { ...http.probe, id: "organizations:get:missing", path: "/v1/organizations/{id}" },
      body: http.body,
    })),
  );
  const extraPy = await runPreviewPython(python, runner, extraSteps, token);
  const extraById = new Map(extraPy.rows.map((row) => [row.id, row]));
  for (const step of extraSteps) {
    const http = extraHttp.get(step.id);
    const sdk = extraById.get(step.id);
    if (!http || !sdk) continue;
    if (step.id.endsWith(":missing")) {
      const clientError = http.probe.status >= 400 && http.probe.status < 500;
      const match = !sdk.ok && clientError;
      rows.push({
        id: step.id,
        http: http.probe,
        sdkOk: sdk.ok,
        match,
        layer: match ? undefined : "adapter",
        cause: match ? `HTTP ${http.probe.status} and official Python raised` : sdk.error ?? `HTTP ${http.probe.status}`,
        class: match ? "match" : "adapter",
        wireHasPolarVersion: Boolean(sdk.wire?.[0]?.requestHeaders?.["polar-version"]),
      });
      continue;
    }
    const match = sdk.ok && jsonEqual(http.body, sdk.value);
    const keys = keyDiff(http.body, sdk.value);
    rows.push({
      id: step.id,
      http: http.probe,
      sdkOk: sdk.ok,
      match,
      layer: match ? undefined : "value",
      cause: match ? undefined : fieldDiff(http.body, sdk.value),
      dropped: keys.dropped.slice(0, 12),
      extra: keys.extra.slice(0, 12),
      wireHasPolarVersion: Boolean(sdk.wire?.[0]?.requestHeaders?.["polar-version"]),
      class: match ? "match" : classifyPythonDiff(keys.dropped, keys.extra, specExtras),
    });
  }

  return {
    package: POLAR_OFFICIAL_PY,
    python: py.python,
    rows,
    matched: rows.filter((row) => row.match).length,
    compared: rows.length,
    specLagFields: namedLag,
  };
}

export function formatPolarPythonCompare(result: PolarPythonCompareResult): string {
  const lines = [
    `Polar official Python ${result.package.package}==${result.package.version} (${result.package.importPath})`,
    `Requires Python ${result.package.requiresPython}. HTTP oracle sends Polar-Version: ${result.package.apiVersion}. Sandbox only.`,
    "",
  ];
  if (result.compared === 0 && result.rows[0]?.layer === "environment") {
    lines.push(result.rows[0].cause ?? "Python 3.11+ missing");
    lines.push("");
    return `${lines.join("\n")}\n`;
  }
  for (const row of result.rows) {
    const mark = row.match ? "MATCH" : "DIFF";
    const extra = row.cause ? ` ${row.cause}` : "";
    const dropped = row.dropped?.length ? ` dropped=${row.dropped.slice(0, 4).join(",")}` : "";
    const wire = row.wireHasPolarVersion ? " wire=Polar-Version" : "";
    lines.push(
      `${mark} ${row.id.padEnd(36)} HTTP ${row.http.status} sdk=${row.sdkOk ? "ok" : "fail"}${wire}${dropped}${extra}`,
    );
  }
  lines.push("", `${result.matched}/${result.compared} official Python values matched HTTP.`);
  const specLag = result.rows.filter((row) => row.class === "spec-lag").length;
  const named = result.specLagFields ?? [];
  if (specLag || named.length) {
    lines.push(
      `${specLag} rows dropped Organization fields the spec-vs-wire engine names on sandbox HTTP and Polar OpenAPI 2026-04 does not: ${named.join(", ") || "none"}. Official TypeScript keeps those keys because it returns JSON. Python follows the typed spec model. Do not call this a current Polar SDK bug.`,
    );
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}
