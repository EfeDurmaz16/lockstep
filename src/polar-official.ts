import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { jsonEqual } from "./normalize.js";
import { polarToken } from "./env.js";
import { firstId, POLAR_SAFE_LISTS_EXPANDED, polarGet, type PolarListTarget, type PolarProbe } from "./polar-live.js";
import { secretsFrom } from "./redact.js";
import { withFetchTrace, type WireTrace } from "./wire.js";

export const POLAR_OFFICIAL_TS = {
  package: "@polar-sh/sdk",
  version: "1.0.0-alpha.17",
  distTag: "next",
  importPath: "@polar-sh/sdk/2026-04",
  apiVersion: "2026-04",
  environment: "sandbox",
} as const;

export interface OfficialPolarNs {
  list?: (query?: Record<string, unknown>) => Promise<unknown>;
  get?: (id: string) => Promise<unknown>;
  listWebhookEndpoints?: (query?: Record<string, unknown>) => Promise<unknown>;
  getWebhookEndpoint?: (id: string) => Promise<unknown>;
}

export interface OfficialPolar {
  organizations: OfficialPolarNs;
  products: OfficialPolarNs;
  customers: OfficialPolarNs;
  orders: OfficialPolarNs;
  subscriptions: OfficialPolarNs;
  checkouts: OfficialPolarNs;
  benefits: OfficialPolarNs;
  discounts: OfficialPolarNs;
  refunds: OfficialPolarNs;
  files: OfficialPolarNs;
  checkoutLinks: OfficialPolarNs;
  customFields: OfficialPolarNs;
  licenseKeys: OfficialPolarNs;
  meters: OfficialPolarNs;
  webhooks: OfficialPolarNs;
  payments: OfficialPolarNs;
  disputes: OfficialPolarNs;
  eventTypes: OfficialPolarNs;
}

interface OfficialRoute {
  resource: keyof OfficialPolar;
  list?: "list" | "listWebhookEndpoints";
  get?: "get" | "getWebhookEndpoint";
}

/** Deterministic Polar official map. Inspected from @polar-sh/sdk@next 1.0.0-alpha.17. */
export const POLAR_OFFICIAL_ROUTES: Record<string, OfficialRoute> = {
  "organizations:list": { resource: "organizations", list: "list" },
  "organizations:get": { resource: "organizations", get: "get" },
  "products:list": { resource: "products", list: "list" },
  "products:get": { resource: "products", get: "get" },
  "customers:list": { resource: "customers", list: "list" },
  "customers:get": { resource: "customers", get: "get" },
  "orders:list": { resource: "orders", list: "list" },
  "orders:get": { resource: "orders", get: "get" },
  "subscriptions:list": { resource: "subscriptions", list: "list" },
  "subscriptions:get": { resource: "subscriptions", get: "get" },
  "checkouts:list": { resource: "checkouts", list: "list" },
  "checkouts:get": { resource: "checkouts", get: "get" },
  "benefits:list": { resource: "benefits", list: "list" },
  "benefits:get": { resource: "benefits", get: "get" },
  "discounts:list": { resource: "discounts", list: "list" },
  "discounts:get": { resource: "discounts", get: "get" },
  "refunds:list": { resource: "refunds", list: "list" },
  "refunds:get": { resource: "refunds", get: "get" },
  "files:list": { resource: "files", list: "list" },
  "checkout-links:list": { resource: "checkoutLinks", list: "list" },
  "checkout-links:get": { resource: "checkoutLinks", get: "get" },
  "custom-fields:list": { resource: "customFields", list: "list" },
  "custom-fields:get": { resource: "customFields", get: "get" },
  "license_keys:list": { resource: "licenseKeys", list: "list" },
  "license_keys:get": { resource: "licenseKeys", get: "get" },
  "meters:list": { resource: "meters", list: "list" },
  "meters:get": { resource: "meters", get: "get" },
  "webhooks:list_webhook_endpoints": { resource: "webhooks", list: "listWebhookEndpoints" },
  "webhooks:get_webhook_endpoint": { resource: "webhooks", get: "getWebhookEndpoint" },
  "payments:list": { resource: "payments", list: "list" },
  "payments:get": { resource: "payments", get: "get" },
  "disputes:list": { resource: "disputes", list: "list" },
  "disputes:get": { resource: "disputes", get: "get" },
  "event-types:list": { resource: "eventTypes", list: "list" },
};

export function polarOfficialSdkPath(cwd = process.cwd()): string {
  return resolve(cwd, "experiments/polar/node_modules/@polar-sh/sdk/dist/2026-04/index.mjs");
}

export async function loadOfficialPolar(cwd = process.cwd()): Promise<(options: { accessToken: string; environment?: "sandbox" | "production" }) => OfficialPolar> {
  const file = polarOfficialSdkPath(cwd);
  if (!existsSync(file)) {
    throw new Error("official @polar-sh/sdk@next is not installed under experiments/polar");
  }
  const mod = (await import(pathToFileURL(file).href)) as {
    createPolar: (options: { accessToken: string; environment?: "sandbox" | "production" }) => OfficialPolar;
  };
  return mod.createPolar;
}

export async function callOfficialPolar(polar: OfficialPolar, operationId: string, input: Record<string, unknown> = {}): Promise<unknown> {
  const route = POLAR_OFFICIAL_ROUTES[operationId];
  if (!route) throw new Error(`no official Polar adapter for ${operationId}`);
  const ns = polar[route.resource];
  if (!ns) throw new Error(`official Polar client missing ${route.resource}`);
  if (route.list) {
    const fn = ns[route.list];
    if (!fn) throw new Error(`official Polar client missing ${route.resource}.${route.list}`);
    const query: Record<string, unknown> = {};
    if (input.limit !== undefined) query.limit = Number(input.limit);
    if (input.page !== undefined) query.page = Number(input.page);
    if (input.slug !== undefined) query.slug = input.slug;
    return fn(query);
  }
  if (route.get) {
    const fn = ns[route.get];
    if (!fn) throw new Error(`official Polar client missing ${route.resource}.${route.get}`);
    const id = input.id;
    if (typeof id !== "string" || !id) throw new Error(`${operationId} needs id`);
    return fn(id);
  }
  throw new Error(`official Polar route ${operationId} has no list or get`);
}

function jsonPlain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function fieldDiff(expected: unknown, observed: unknown, path = "$"): string | undefined {
  if (jsonEqual(expected, observed)) return undefined;
  if (isRecord(expected) && isRecord(observed)) {
    const keys = new Set([...Object.keys(expected), ...Object.keys(observed)]);
    for (const key of keys) {
      if (!(key in observed)) return `${path}.${key}: missing on official SDK`;
      if (!(key in expected)) return `${path}.${key}: extra on official SDK`;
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
  return `${path}: HTTP and official SDK values differ`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export interface PolarOfficialCompareRow {
  id: string;
  http: PolarProbe;
  sdkOk: boolean;
  match: boolean;
  layer?: "value" | "transport" | "adapter" | "auth";
  cause?: string;
  wireMethod?: string;
  wireHasPolarVersion?: boolean;
  wireContentType?: string;
}

export interface PolarOfficialCompareResult {
  package: typeof POLAR_OFFICIAL_TS;
  rows: PolarOfficialCompareRow[];
  matched: number;
  compared: number;
}

function firstIdFrom(body: unknown): string | undefined {
  return firstId(body);
}

export async function comparePolarOfficial(limit = 5, cwd = process.cwd()): Promise<PolarOfficialCompareResult> {
  const token = polarToken();
  if (!token) throw new Error("missing LOCKSTEP_TOKEN / POLAR_ACCESS_TOKEN");
  const createPolar = await loadOfficialPolar(cwd);
  const polar = createPolar({ accessToken: token, environment: "sandbox" });
  const versionHeaders = { "Polar-Version": POLAR_OFFICIAL_TS.apiVersion };
  const targets: PolarListTarget[] = POLAR_SAFE_LISTS_EXPANDED.slice(0, Math.max(1, limit));
  const rows: PolarOfficialCompareRow[] = [];
  const extras = secretsFrom(token);
  void extras;

  for (const target of targets) {
    const http = await polarGet(target.path, token, versionHeaders);
    let sdkValue: unknown;
    let traces: WireTrace[] = [];
    let sdkOk = true;
    let cause: string | undefined;
    let layer: PolarOfficialCompareRow["layer"];
    try {
      const traced = await withFetchTrace(() => callOfficialPolar(polar, target.id, { limit: 5 }));
      sdkValue = jsonPlain(traced.value);
      traces = traced.traces;
    } catch (error) {
      sdkOk = false;
      layer = "adapter";
      cause = error instanceof Error ? error.message : String(error);
    }
    const match = sdkOk && jsonEqual(http.body, sdkValue);
    if (sdkOk && !match) {
      layer = "value";
      cause = fieldDiff(http.body, sdkValue);
    }
    const wire = traces[0];
    rows.push({
      id: target.id,
      http: { ...http.probe, id: target.id },
      sdkOk,
      match,
      layer: match ? undefined : layer,
      cause,
      wireMethod: wire?.method,
      wireHasPolarVersion: Boolean(wire?.requestHeaders["polar-version"]),
      wireContentType: wire?.requestHeaders["content-type"],
    });

    if (!http.probe.ok || !target.retrieve) continue;
    const id = firstIdFrom(http.body);
    if (!id) continue;
    const retrieveHttp = await polarGet(target.retrieve.path(id), token, versionHeaders);
    let retrieveSdk: unknown;
    let retrieveOk = true;
    let retrieveCause: string | undefined;
    let retrieveLayer: PolarOfficialCompareRow["layer"];
    let retrieveTraces: WireTrace[] = [];
    try {
      const traced = await withFetchTrace(() => callOfficialPolar(polar, target.retrieve!.id, { id }));
      retrieveSdk = jsonPlain(traced.value);
      retrieveTraces = traced.traces;
    } catch (error) {
      retrieveOk = false;
      retrieveLayer = "adapter";
      retrieveCause = error instanceof Error ? error.message : String(error);
    }
    const retrieveMatch = retrieveOk && jsonEqual(retrieveHttp.body, retrieveSdk);
    if (retrieveOk && !retrieveMatch) {
      retrieveLayer = "value";
      retrieveCause = fieldDiff(retrieveHttp.body, retrieveSdk);
    }
    const retrieveWire = retrieveTraces[0];
    rows.push({
      id: target.retrieve.id,
      http: { ...retrieveHttp.probe, id: target.retrieve.id, path: target.retrieve.path("{id}"), capturedId: true },
      sdkOk: retrieveOk,
      match: retrieveMatch,
      layer: retrieveMatch ? undefined : retrieveLayer,
      cause: retrieveCause,
      wireMethod: retrieveWire?.method,
      wireHasPolarVersion: Boolean(retrieveWire?.requestHeaders["polar-version"]),
      wireContentType: retrieveWire?.requestHeaders["content-type"],
    });
  }

  return {
    package: POLAR_OFFICIAL_TS,
    rows,
    matched: rows.filter((row) => row.match).length,
    compared: rows.length,
  };
}

export function formatPolarOfficialCompare(result: PolarOfficialCompareResult): string {
  const lines = [
    `Polar official TypeScript ${result.package.package}@${result.package.version} (${result.package.importPath})`,
    `HTTP oracle sends Polar-Version: ${result.package.apiVersion}. Sandbox only.`,
    "",
  ];
  for (const row of result.rows) {
    const mark = row.match ? "MATCH" : "DIFF";
    const extra = row.cause ? ` ${row.cause}` : "";
    const wire = row.wireHasPolarVersion ? " wire=Polar-Version" : "";
    lines.push(
      `${mark} ${row.id.padEnd(36)} HTTP ${row.http.status} sdk=${row.sdkOk ? "ok" : "fail"}${wire}${extra}`,
    );
  }
  lines.push("", `${result.matched}/${result.compared} official TypeScript values matched HTTP.`);
  lines.push("");
  return `${lines.join("\n")}\n`;
}
