/**
 * A driver runs one surface's examples on one job's recording server. A job owns its server and runs one call at a
 * time on it, so a driver never shares a window. Hosts are long lived: a driver starts its host on the first
 * example and keeps it until the job ends; only the CLI spawns once per example, inside its host.
 */
import type { ExampleLang } from "../../examples/types.js";
import type { RecordingServer } from "../../wirekit/server.js";
import type { Exchange } from "../../wirekit/exchange.js";
import type { Outcome } from "../../wirekit/protocol.js";
import type { ParityCase } from "../evidence.js";
import type { ParityKit } from "../kit.js";
import type { ParityStatus, ParitySurface } from "../types.js";

export type DriverResult =
  | { kind: "ran"; outcome: Outcome; wire: Exchange[]; ms: number }
  /** The cell is not compared: excluded by the catalog, refused, not run (a toolchain is missing), or an error before a call. */
  | { kind: Extract<ParityStatus, "excluded" | "refused" | "not-run" | "error">; detail: string };

export interface Driver {
  readonly surface: ParitySurface;
  run(callId: string, example: ParityCase): Promise<DriverResult>;
  close(): Promise<void>;
}

export interface DriverContext {
  kit: ParityKit;
  /** The job's recording server. */
  server: RecordingServer;
  /** The credential every surface is configured with: a fake one, the server is a stand-in. */
  credential: string;
  /** Scratch directory of this job and surface. */
  scratch: string;
  goCacheDir: string;
  callTimeoutMs?: number;
}

/** The example language of a surface; http reads none. */
export const LANG_OF: Readonly<Record<Exclude<ParitySurface, "http">, ExampleLang>> = Object.freeze({
  ts: "ts",
  python: "python",
  "python-async": "python-async",
  go: "go",
  cli: "cli",
  mcp: "mcp",
});

/**
 * The job's server as a surface sees it: its URL carries the contract's base path, so a client built with it as
 * its base URL calls the paths the spec declares. Windows and scripts are the job's server's own.
 */
export function withBasePath(server: RecordingServer, basePath: string): RecordingServer {
  return {
    get url() {
      return `${server.url}${basePath}`;
    },
    get port() {
      return server.port;
    },
    load: (script) => server.load(script),
    openWindow: (callId) => server.openWindow(callId),
    closeWindow: (options) => server.closeWindow(options),
    exchanges: () => server.exchanges(),
    unmatched: () => server.unmatched(),
    reset: () => server.reset(),
    close: () => server.close(),
  };
}

/** Why a cell has no example in this language: the catalog's skip reason, or the missing file. */
export function excludedBecause(example: ParityCase, lang: ExampleLang): string | undefined {
  if (example.entry.files[lang]) return undefined;
  return example.entry.skip[lang] ?? `the catalog names no ${lang} example`;
}

export const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
