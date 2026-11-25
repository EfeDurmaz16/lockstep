import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A scripted loopback server for kit tests: real sockets on 127.0.0.1, one scripted answer per request,
// every request recorded. Vendored into a kit's tests only, never into sdk/core, because it imports Node
// built-ins.

export interface ScriptedResponse {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body?: string | Uint8Array;
  /** Wait this long before answering. */
  readonly delayMs?: number;
  /** Written one piece at a time after the headers (an event stream), each after its own delay. */
  readonly chunks?: readonly { readonly text: string; readonly delayMs?: number }[];
  /** Destroy the socket instead of answering (a connection reset). */
  readonly reset?: boolean;
  /** Destroy the socket after the last chunk instead of ending the body (a dropped stream). */
  readonly resetAfterChunks?: boolean;
}

export interface RecordedRequest {
  readonly method: string;
  /** Path and query as the client sent them. */
  readonly url: string;
  /** Lower-case header names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type Script = readonly ScriptedResponse[] | ((request: RecordedRequest, index: number) => ScriptedResponse);

export interface ScriptedServer {
  /** http://127.0.0.1:<port> */
  readonly url: string;
  readonly requests: RecordedRequest[];
  close(): Promise<void>;
}

function headerRecord(request: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) out[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return out;
}

/** Start a server that answers the nth request with script[n] (the last entry repeats) or script(request, n). */
export async function startScriptedServer(script: Script): Promise<ScriptedServer> {
  const requests: RecordedRequest[] = [];
  const answer = (request: RecordedRequest, index: number): ScriptedResponse => {
    if (typeof script === "function") return script(request, index);
    const list = script as readonly ScriptedResponse[];
    return list[Math.min(index, list.length - 1)] ?? { status: 500, body: "script exhausted" };
  };
  const server = createServer((incoming: IncomingMessage, outgoing: ServerResponse) => {
    const chunks: Uint8Array[] = [];
    incoming.on("data", (chunk: Uint8Array) => chunks.push(chunk));
    incoming.on("end", () => {
      const recorded: RecordedRequest = {
        method: incoming.method ?? "GET",
        url: incoming.url ?? "/",
        headers: headerRecord(incoming),
        body: new TextDecoder().decode(concat(chunks)),
      };
      const index = requests.length;
      requests.push(recorded);
      const scripted = answer(recorded, index);
      const reply = (): void => {
        if (scripted.reset) {
          incoming.socket.destroy();
          return;
        }
        outgoing.writeHead(scripted.status ?? 200, scripted.headers ?? {});
        if (!scripted.chunks) {
          outgoing.end(scripted.body ?? "");
          return;
        }
        const pieces = [...scripted.chunks];
        const next = (): void => {
          const piece = pieces.shift();
          if (!piece) {
            if (scripted.resetAfterChunks) incoming.socket.destroy();
            else outgoing.end();
            return;
          }
          setTimeout(() => {
            if (!outgoing.destroyed) outgoing.write(piece.text, next);
          }, piece.delayMs ?? 0);
        };
        next();
      };
      if (scripted.delayMs) setTimeout(reply, scripted.delayMs);
      else reply();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
