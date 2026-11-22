import { polarToken } from "./polar-token.js";
import { redactValue, secretsFrom } from "../../src/redact.js";
import { withFetchTrace, type WireTrace } from "../../src/wire.js";

export const POLAR_SANDBOX = "https://sandbox-api.polar.sh";

export interface PolarListTarget {
  id: string;
  path: string;
  retrieve?: { id: string; path: (id: string) => string };
}

/** Core-API GET lists. No customer-portal, OAuth, export, or date-required metrics. */
export const POLAR_SAFE_LISTS: PolarListTarget[] = [
  { id: "organizations:list", path: "/v1/organizations/?limit=5", retrieve: { id: "organizations:get", path: (id) => `/v1/organizations/${id}` } },
  { id: "products:list", path: "/v1/products/?limit=5", retrieve: { id: "products:get", path: (id) => `/v1/products/${id}` } },
  { id: "customers:list", path: "/v1/customers/?limit=5", retrieve: { id: "customers:get", path: (id) => `/v1/customers/${id}` } },
  { id: "orders:list", path: "/v1/orders/?limit=5", retrieve: { id: "orders:get", path: (id) => `/v1/orders/${id}` } },
  { id: "subscriptions:list", path: "/v1/subscriptions/?limit=5", retrieve: { id: "subscriptions:get", path: (id) => `/v1/subscriptions/${id}` } },
];

export const POLAR_SAFE_LISTS_EXPANDED: PolarListTarget[] = [
  ...POLAR_SAFE_LISTS,
  { id: "checkouts:list", path: "/v1/checkouts/?limit=5", retrieve: { id: "checkouts:get", path: (id) => `/v1/checkouts/${id}` } },
  { id: "benefits:list", path: "/v1/benefits/?limit=5", retrieve: { id: "benefits:get", path: (id) => `/v1/benefits/${id}` } },
  { id: "discounts:list", path: "/v1/discounts/?limit=5", retrieve: { id: "discounts:get", path: (id) => `/v1/discounts/${id}` } },
  { id: "refunds:list", path: "/v1/refunds/?limit=5", retrieve: { id: "refunds:get", path: (id) => `/v1/refunds/${id}` } },
  { id: "files:list", path: "/v1/files/?limit=5" },
  { id: "checkout-links:list", path: "/v1/checkout-links/?limit=5", retrieve: { id: "checkout-links:get", path: (id) => `/v1/checkout-links/${id}` } },
  { id: "custom-fields:list", path: "/v1/custom-fields/?limit=5", retrieve: { id: "custom-fields:get", path: (id) => `/v1/custom-fields/${id}` } },
  { id: "license_keys:list", path: "/v1/license-keys/?limit=5", retrieve: { id: "license_keys:get", path: (id) => `/v1/license-keys/${id}` } },
  { id: "meters:list", path: "/v1/meters/?limit=5", retrieve: { id: "meters:get", path: (id) => `/v1/meters/${id}` } },
  { id: "webhooks:list_webhook_endpoints", path: "/v1/webhooks/endpoints?limit=5", retrieve: { id: "webhooks:get_webhook_endpoint", path: (id) => `/v1/webhooks/endpoints/${id}` } },
  { id: "payments:list", path: "/v1/payments/?limit=5", retrieve: { id: "payments:get", path: (id) => `/v1/payments/${id}` } },
  { id: "disputes:list", path: "/v1/disputes/?limit=5", retrieve: { id: "disputes:get", path: (id) => `/v1/disputes/${id}` } },
  { id: "event-types:list", path: "/v1/event-types/?limit=5" },
];

export interface PolarProbe {
  id?: string;
  host: string;
  path: string;
  status: number;
  ok: boolean;
  keys: string[];
  itemKeys?: string[];
  itemCount?: number;
  capturedId?: boolean;
  error?: string;
  ms?: number;
}

export interface PolarMatrixResult {
  lists: PolarProbe[];
  retrieves: PolarProbe[];
}

function firstItem(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items) || items.length === 0) return undefined;
  const item = items[0];
  if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
  return item as Record<string, unknown>;
}

export function firstId(body: unknown): string | undefined {
  const item = firstItem(body);
  const id = item?.id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

export function firstSlug(body: unknown): string | undefined {
  const item = firstItem(body);
  const slug = item?.slug;
  return typeof slug === "string" && slug.length > 0 ? slug : undefined;
}

function summarize(id: string | undefined, path: string, status: number, body: unknown, ms?: number): PolarProbe {
  const record = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  const items = record && Array.isArray(record.items) ? record.items : undefined;
  const item = firstItem(body);
  const detail = record && typeof record.detail === "string" ? record.detail : undefined;
  return {
    id,
    host: "sandbox-api.polar.sh",
    path,
    status,
    ok: status >= 200 && status < 300,
    keys: record ? Object.keys(record).slice(0, 16) : [],
    itemKeys: item ? Object.keys(item).slice(0, 20) : undefined,
    itemCount: items?.length,
    capturedId: Boolean(firstId(body)),
    error: detail,
    ms,
  };
}

export async function polarGet(
  path: string,
  token = polarToken(),
  headers: Record<string, string> = {},
): Promise<{ probe: PolarProbe; trace: WireTrace | undefined; body: unknown }> {
  if (!token) throw new Error("missing LOCKSTEP_TOKEN / POLAR_ACCESS_TOKEN");
  const url = `${POLAR_SANDBOX}${path.startsWith("/") ? path : `/${path}`}`;
  const extras = secretsFrom(token);
  const { value, traces } = await withFetchTrace(async () => {
    const response = await fetch(url, {
      headers: { accept: "application/json", authorization: `Bearer ${token}`, ...headers },
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { text: text.slice(0, 80) };
    }
    return { status: response.status, body };
  });
  const probe = summarize(undefined, path, value.status, value.body, traces[0]?.ms);
  const raw = traces[0];
  const trace = raw ? (redactValue({ ...raw }, extras) as WireTrace) : undefined;
  return { probe, trace, body: redactValue(value.body, extras) };
}

export async function firstSafePolarRead(): Promise<{ probe: PolarProbe; trace: WireTrace | undefined }> {
  const result = await polarGet("/v1/organizations/?limit=1");
  return { probe: { ...result.probe, id: "organizations:list" }, trace: result.trace };
}

export async function polarReadMatrix(limit = 5): Promise<PolarMatrixResult> {
  const targets = POLAR_SAFE_LISTS_EXPANDED.slice(0, Math.max(1, limit));
  const lists: PolarProbe[] = [];
  const retrieves: PolarProbe[] = [];
  for (const target of targets) {
    const { probe, body } = await polarGet(target.path);
    lists.push({ ...probe, id: target.id });
    if (!probe.ok || !target.retrieve) continue;
    const id = firstId(body);
    if (!id) continue;
    const retrieve = await polarGet(target.retrieve.path(id));
    retrieves.push({
      ...retrieve.probe,
      id: target.retrieve.id,
      capturedId: true,
      path: target.retrieve.path("{id}"),
    });
  }
  return { lists, retrieves };
}

export function formatPolarProbe(probe: PolarProbe): string {
  const count = probe.itemCount === undefined ? "" : ` items=${probe.itemCount}`;
  const err = probe.error ? ` ${probe.error}` : "";
  const name = probe.id ? `${probe.id} ` : "";
  return `Polar sandbox GET ${name}${probe.path} → ${probe.status}${count} keys=${probe.keys.join(",") || "none"}${err}\n`;
}

export function formatPolarMatrix(result: PolarMatrixResult): string {
  const lines = ["Polar sandbox read matrix (HTTP only, sandbox-api.polar.sh)", ""];
  for (const probe of [...result.lists, ...result.retrieves]) {
    const kind = probe.id?.includes(":get") || probe.id?.includes("get_") ? "retrieve" : "list";
    const extra =
      probe.itemKeys && probe.itemKeys.length
        ? ` itemKeys=${probe.itemKeys.slice(0, 8).join(",")}`
        : probe.capturedId
          ? " id=yes"
          : "";
    lines.push(
      `${probe.ok ? "PASS" : "FAIL"} ${kind.padEnd(8)} ${(probe.id ?? "").padEnd(36)} ${probe.status} items=${probe.itemCount ?? "-"} keys=${probe.keys.join(",") || "none"}${extra}`,
    );
  }
  const ok = [...result.lists, ...result.retrieves].filter((probe) => probe.ok).length;
  const total = result.lists.length + result.retrieves.length;
  lines.push("", `${ok}/${total} HTTP 2xx. lists=${result.lists.length} retrieves=${result.retrieves.length}`);
  lines.push("");
  return `${lines.join("\n")}\n`;
}
