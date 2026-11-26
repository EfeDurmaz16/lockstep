/**
 * The reference server: the stand-in (src/targets/standin.ts) on the kernel recording server.
 *
 * It answers from the contract: seeded records per resource, what a caller creates, pagination
 * where the spec declares it, and a declared 4xx for a request that breaks the spec. It reads
 * OpenAPI and Swagger 2 only; a GraphQL API has no stand-in.
 *
 * What this file adds on top of the stand-in, because a person or a test talks to it directly:
 * the token is compared (the banner of `lockstep serve` names it), and one request can be armed
 * to get a 429, a 409 or no answer at all.
 */
import { contractOf } from "./contract/doc.js";
import { formDecode, queryPairs } from "./contract/params.js";
import { readSecurity } from "./contract/security.js";
import type { Contract, WirePlacement } from "./contract/types.js";
import { indexGraph } from "./graph/index.js";
import { legacyOrigin } from "./graph/legacy.js";
import type { ApiIR } from "./ir.js";
import { standInTarget } from "./targets/standin.js";
import { startRecordingServer, type Respond, type WireRequest } from "./wirekit/index.js";

export const REFERENCE_TOKEN = "LOCKSTEP_TOKEN";

export interface ServeHandle {
  url: string;
  token: string;
  close: () => Promise<void>;
  /** The next request to this operation (its method and path template) is answered 429 with retry-after 0. */
  armRateLimit: (method: string, path: string) => void;
  /** The next request to this operation is answered 409. */
  armConflict: (method: string, path: string) => void;
  /** The next request to this operation gets no answer until the caller gives up or the server closes. */
  armHang: (method: string, path: string) => void;
  /** Back to the seeded records; nothing armed. */
  reset: () => void;
}

/** What `observe` is handed. The same fields the server before the stand-in gave it. */
export interface ServedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

const CONTRACTS = new WeakMap<ApiIR, Contract>();

/**
 * The contract behind a legacy view: its graph and the document that graph was lowered from.
 * The one place a command that still holds an ApiIR gets a Contract. Throws for a view with no
 * OpenAPI document behind it (GraphQL SDL, an IR built by hand or read from ir.json).
 */
export function contractOfApi(api: ApiIR): Contract {
  const known = CONTRACTS.get(api);
  if (known) return known;
  const origin = legacyOrigin(api);
  if (!origin?.doc) throw new Error(`${api.name}: no OpenAPI or Swagger 2 document behind this API, so there is no contract to serve or check it by`);
  const contract = contractOf(origin.doc, origin.graph, indexGraph(origin.graph));
  CONTRACTS.set(api, contract);
  return contract;
}

function presented(request: WireRequest, placement: WirePlacement): string | undefined {
  if (placement.in === "query") return queryPairs(request.query).find(([name]) => name === placement.name)?.[1];
  const header = (name: string): string | undefined => request.headers.find(([key]) => key === name.toLowerCase())?.[1];
  if (placement.in === "cookie") {
    for (const part of (header("cookie") ?? "").split(";")) {
      const at = part.indexOf("=");
      if (at > 0 && part.slice(0, at).trim() === placement.name) return formDecode(part.slice(at + 1).trim());
    }
    return undefined;
  }
  return header(placement.name);
}

function accepts(token: string, placement: WirePlacement, value: string | undefined): boolean {
  if (placement.scheme === "bearer") return value === (token.includes(" ") ? token : `Bearer ${token}`);
  if (placement.scheme === "basic") return value === `Basic ${Buffer.from(token.includes(":") ? token : `${token}:`).toString("base64")}`;
  return value === token;
}

const ARMED: Readonly<Record<"rate-limit" | "conflict" | "hang", Respond>> = {
  "rate-limit": { status: 429, headers: { "retry-after": "0", "x-request-id": "ref-429" }, body: { json: { error: "rate_limited" } } },
  conflict: { status: 409, headers: { "x-request-id": "ref-409" }, body: { json: { error: "conflict" } } },
  // A responder cannot drop a socket; a first byte this far away is the same to a caller with a timeout.
  hang: { status: 504, delayMs: 24 * 60 * 60 * 1000 },
};

export async function startReferenceServer(
  ir: ApiIR,
  port = 0,
  options?: {
    token?: string;
    /** Sees every request before it is answered. */
    observe?: (request: ServedRequest) => void;
  },
): Promise<ServeHandle> {
  const contract = contractOfApi(ir);
  const token = options?.token ?? REFERENCE_TOKEN;
  // The default page size (20), not the 2 a check run judges on (RUN_PAGE_SIZE in src/engine/run.ts):
  // a person reading this server wants lists the size an API returns; a run wants a second page out of three seeds.
  let target = standInTarget(contract);
  let armed: Array<{ key: string; kind: keyof typeof ARMED }> = [];
  let seq = 0;
  const arm = (kind: keyof typeof ARMED) => (method: string, path: string): void => {
    armed.push({ key: `${method.toUpperCase()} ${path}`, kind });
  };

  const server = await startRecordingServer({
    port,
    responder: async (request) => {
      options?.observe?.({
        method: request.method,
        path: request.path,
        query: new URLSearchParams(request.query),
        headers: Object.fromEntries(request.headers),
        body: Buffer.from(request.bodyBase64, "base64"),
      });
      const route = contract.route(request.method, request.path);
      const operation = route.kind === "match" ? contract.operation(route.value) : undefined;
      if (operation) {
        const security = readSecurity(operation, request);
        if (security.satisfied && !security.found.every((placement) => accepts(token, placement, presented(request, placement)))) {
          return { status: 401, body: { json: { error: "unauthorized" } } };
        }
        // A request with no credential where one is declared is the stand-in's to refuse; it uses up nothing armed.
        const at = security.satisfied ? armed.findIndex((row) => row.key === `${operation.node.route.method.toUpperCase()} ${operation.node.route.path}`) : -1;
        if (at >= 0) return ARMED[armed.splice(at, 1)[0]!.kind];
      }
      const answer = await target.respond(request, { seq: seq++, attempt: 0, subject: "control" });
      return "fault" in answer ? { status: 502, body: { text: "the stand-in asked for a fault the reference server cannot produce" } } : answer;
    },
  });

  return {
    url: server.url,
    token,
    armRateLimit: arm("rate-limit"),
    armConflict: arm("conflict"),
    armHang: arm("hang"),
    reset: () => {
      target = standInTarget(contract);
      armed = [];
    },
    close: () => server.close(),
  };
}
