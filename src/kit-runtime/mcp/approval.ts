/**
 * Human approval of one gated call (design-pr7 5.8, founder default D11: one approval text for every path).
 *
 * Path B, the loopback page: when the client can show no form of its own and the server runs over stdio, the server
 * opens (once) an HTTP listener on 127.0.0.1 at a random port, under a random path secret. Each pending approval is a
 * page that shows the request summary and the redacted arguments; approving is a same-origin POST carrying the
 * page's own token. The page's link goes to the server's log (stderr), which the operator reads, and never into a
 * tool result: a model that holds the link can fetch the page and approve its own call. The model gets the approval
 * id only, then calls the same tool again with the same arguments and that id; the server runs it only when that id
 * was approved on the page, the arguments' digest matches, it was not used and it has not expired.
 *
 * Honest limit: an agent that can read the server's log, or run commands as the user, can find the link and approve
 * its own call. This path stops a model that can only call tools or fetch URLs it is given; it does not stop that.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ApprovalRequest } from "../core/safety.js";

/** What a human is asked to approve. */
export interface ApprovalAsk {
  tool: string;
  request: ApprovalRequest;
  /** The call's arguments with secrets redacted, as JSON text. */
  arguments: string;
}

/** The one approval text (D11): every path shows these words. */
export function approvalText(ask: ApprovalAsk): { title: string; message: string } {
  const what = ask.request.class === "money" ? "moves money" : "deletes or ends something that cannot be restored";
  return {
    title: `Approve ${ask.tool}?`,
    message: `An agent asks to call ${ask.tool}, which ${what}: ${ask.request.summary}. Reason it is gated: ${ask.request.reason}. Approve only if you meant this exact call. Arguments: ${ask.arguments}`,
  };
}

export type ApprovalOutcome = "approved" | "declined" | "pending" | "mismatch" | "unknown";

export interface ApprovalDesk {
  /**
   * Opens a pending approval and returns its id and page URL. The URL is for the operator's log only. Rejects with
   * TooManyApprovals when `maxOpen` approvals are already waiting.
   */
  open(ask: ApprovalAsk): Promise<{ id: string; url: string; expiresAt: number }>;
  /** Uses an approval for exactly this tool and digest. "approved" is returned once per id. */
  consume(id: string, tool: string, argsDigest: string): ApprovalOutcome;
  close(): Promise<void>;
}

interface Pending {
  id: string;
  ask: ApprovalAsk;
  token: string;
  exp: number;
  status: "pending" | "approved" | "declined";
}

export interface DeskOptions {
  /** 0 or absent: a random free port. */
  port?: number;
  ttlMs?: number;
  /** How many approvals may wait at once (default 32). */
  maxOpen?: number;
  now?: () => number;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_OPEN = 32;

/** open() when `maxOpen` approvals are already waiting: a model retrying a gated call cannot grow the desk. */
export class TooManyApprovals extends Error {
  constructor(readonly waiting: number) {
    super(`${waiting} approvals are already waiting for a human`);
    this.name = "TooManyApprovals";
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function page(pending: Pending, action: string, note?: string): string {
  const text = approvalText(pending.ask);
  const state = pending.status === "pending" ? "" : `<p class="state">This request is ${pending.status}.</p>`;
  const form = pending.status === "pending"
    ? `<form method="post" action="${escapeHtml(action)}"><input type="hidden" name="token" value="${escapeHtml(pending.token)}"><button name="decision" value="approve">Approve this call</button> <button name="decision" value="decline">Decline</button></form>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(text.title)}</title>`
    + `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem}pre{white-space:pre-wrap;word-break:break-word;background:#f4f4f4;padding:1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}.state{font-weight:600}</style></head><body>`
    + `<h1>${escapeHtml(text.title)}</h1><p>${escapeHtml(pending.ask.request.summary)}</p><p>${escapeHtml(pending.ask.request.reason)}</p>`
    + `<p>Arguments:</p><pre>${escapeHtml(pending.ask.arguments)}</pre>${note ? `<p class="state">${escapeHtml(note)}</p>` : ""}${state}${form}</body></html>`;
}

async function readForm(request: IncomingMessage, limit = 4096): Promise<URLSearchParams | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) return undefined;
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** The loopback approval desk. Nothing listens until the first open(). */
export function createApprovalDesk(options: DeskOptions = {}): ApprovalDesk {
  const now = options.now ?? (() => Date.now());
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const maxOpen = options.maxOpen ?? DEFAULT_MAX_OPEN;
  const secret = randomBytes(24).toString("base64url");
  const pending = new Map<string, Pending>();
  let server: Server | undefined;
  let origin: string | undefined;
  let listening: Promise<void> | undefined;

  const send = (response: ServerResponse, status: number, body: string): void => {
    response.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    });
    response.end(body);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const host = request.headers.host;
    // DNS rebinding: only the exact loopback origin this desk listens on.
    if (!origin || host !== origin.slice("http://".length)) return send(response, 421, "wrong host");
    const url = new URL(request.url ?? "/", origin);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2 || !same(parts[0]!, secret)) return send(response, 404, "not found");
    const item = pending.get(parts[1]!);
    if (!item) return send(response, 404, "not found");
    if (item.status === "pending" && item.exp <= now()) item.status = "declined";
    if (request.method === "GET") return send(response, 200, page(item, url.pathname));
    if (request.method !== "POST") return send(response, 405, "method not allowed");
    const from = request.headers.origin;
    if (from !== undefined && from !== origin) return send(response, 403, "cross-origin request refused");
    const form = await readForm(request);
    if (!form || !same(form.get("token") ?? "", item.token)) return send(response, 403, "bad token");
    if (item.status !== "pending") return send(response, 409, page(item, url.pathname));
    const decision = form.get("decision");
    item.status = decision === "approve" ? "approved" : "declined";
    return send(response, 200, page(item, url.pathname, item.status === "approved" ? "Approved. The agent can now run this call once." : "Declined. Nothing will be sent."));
  };

  const listen = (): Promise<void> => {
    if (listening) return listening;
    listening = new Promise<void>((resolve, reject) => {
      const created = createServer((request, response) => {
        handle(request, response).catch(() => {
          if (!response.headersSent) send(response, 500, "error");
        });
      });
      created.once("error", reject);
      created.listen(options.port ?? 0, "127.0.0.1", () => {
        const address = created.address();
        if (!address || typeof address === "string") return reject(new Error("the approval page could not listen"));
        origin = `http://127.0.0.1:${address.port}`;
        created.unref();
        server = created;
        resolve();
      });
    });
    return listening;
  };

  /** Drops every approval past its expiry: an expired one can be neither approved nor used. */
  const prune = (): void => {
    const at = now();
    for (const [id, item] of pending) if (item.exp <= at) pending.delete(id);
  };

  return {
    async open(ask) {
      prune();
      if (pending.size >= maxOpen) throw new TooManyApprovals(pending.size);
      await listen();
      const id = randomBytes(12).toString("base64url");
      const exp = now() + ttl;
      pending.set(id, { id, ask, token: randomBytes(24).toString("base64url"), exp, status: "pending" });
      return { id, url: `${origin}/${secret}/${id}`, expiresAt: exp };
    },
    consume(id, tool, argsDigest) {
      const item = pending.get(id);
      if (!item) return "unknown";
      if (item.exp <= now()) {
        pending.delete(id);
        return item.status === "pending" || item.status === "declined" ? "declined" : "unknown";
      }
      if (item.ask.tool !== tool || item.ask.request.argsDigest !== argsDigest) return "mismatch";
      if (item.status === "approved" || item.status === "declined") {
        // Used or answered: the entry goes, so the page of it is gone too.
        pending.delete(id);
        return item.status;
      }
      return item.status;
    },
    async close() {
      const current = server;
      server = undefined;
      if (current) await new Promise<void>((resolve) => current.close(() => resolve()));
    },
  };
}
