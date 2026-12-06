/**
 * The README and quickstart fences of a kit with examples/catalog.yaml (design-pr7 seam S5-3). Each fence with a
 * language is an include of a tested example (`<!-- example: <id> <lang> -->` on the line before it, and the fence
 * is that example's tagged text) or a static kind (`<!-- static: <kind> -->`) the generator's fence lint checks.
 * Parity proves the example; the fence is proven when its text is the example's.
 *
 * checkFences finds the fences that are neither (LS-PARITY-FENCE). fenceRunner is how the docs subject of `check`
 * runs a catalog kit's fence: the example's program, through the same driver as its parity column, on the check's
 * session instead of a job's recording server.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CATALOG_FILE } from "../examples/catalog.js";
import type { ExampleCatalog, ExampleEntry, ExampleLang } from "../examples/types.js";
import type { Finding } from "../findings/types.js";
import type { SubjectCall, SubjectDeps } from "../subjects/types.js";
import { markedFences, type FenceMark } from "../subjects/docs.js";
import type { EvidenceRecord, ProxySession } from "../targets/types.js";
import { WirekitError, type Outcome } from "../wirekit/protocol.js";
import type { RecordingServer } from "../wirekit/server.js";
import { cliPlan } from "./drivers/cli.js";
import type { Driver, DriverContext } from "./drivers/driver.js";
import { adapterPlan, goExampleProgram, goPlan, hostDriver, type HostPlan } from "./drivers/language.js";
import { mcpPlan } from "./drivers/mcp.js";
import { casesFromCatalog, type ParityCase } from "./evidence.js";
import { fenceFinding } from "./findings.js";
import { openParityKit, readCatalog, snippetReader, type ParityKit } from "./kit.js";
import type { ParitySurface } from "./types.js";

/** The parity column that runs a fence of each example language. A curl fence runs as written (src/subjects/docs.ts). */
export const FENCE_SURFACE: Readonly<Partial<Record<string, Exclude<ParitySurface, "http">>>> = Object.freeze({
  ts: "ts",
  python: "python",
  "python-async": "python-async",
  go: "go",
  cli: "cli",
  mcp: "mcp",
});

function jsonEqual(a: string, b: string): boolean {
  try {
    return isDeepStrictEqual(JSON.parse(a), JSON.parse(b));
  } catch {
    return false;
  }
}

/** Why a fence marked as an include is not the example's text; undefined when it is. */
export function fenceProblem(code: string, mark: Extract<FenceMark, { kind: "example" }>, catalog: ExampleCatalog, snippet: ParityKit["snippet"]): string | undefined {
  const entry: ExampleEntry | undefined = catalog.entries.find((row) => row.id === mark.id);
  if (!entry) return `the marker names ${mark.id}, which ${CATALOG_FILE} does not hold`;
  const lang = mark.lang as ExampleLang;
  if (!entry.files[lang]) return `${CATALOG_FILE} has no ${mark.lang} example of ${mark.id}${entry.skip[lang] ? `: ${entry.skip[lang]}` : ""}`;
  const text = snippet(entry, lang);
  if (text === undefined) return `${entry.files[lang]!.path} holds no text tagged ${entry.files[lang]!.tag}`;
  // As the generator's fence lint compares them: an MCP call as JSON, any other text byte for byte.
  const same = lang === "mcp" ? jsonEqual(code, text) : text.replace(/\n+$/, "") === code.replace(/\n+$/, "");
  return same ? undefined : `the fence is not the tested text of ${mark.id} ${mark.lang} (${entry.files[lang]!.path})`;
}

export interface FenceCheck {
  /** Fences with a language in the README and quickstart. */
  fences: number;
  /** Of those, includes whose text is the tested example's. */
  included: number;
  /** Of those, static kinds: the generator's fence lint checks them. */
  statics: number;
  findings: Finding[];
}

/** The README and quickstart fences of a catalog kit: each an include of a tested example or a static kind. */
export function checkFences(kitDir: string): FenceCheck {
  const dir = resolve(kitDir);
  const catalog = readCatalog(readFileSync(join(dir, CATALOG_FILE), "utf8"));
  const snippet = snippetReader(dir);
  const check: FenceCheck = { fences: 0, included: 0, statics: 0, findings: [] };
  for (const fence of markedFences(dir)) {
    check.fences += 1;
    if (fence.mark?.kind === "static") {
      check.statics += 1;
      continue;
    }
    const excerpt = fence.code.split("\n")[0] ?? "";
    const problem = fence.mark ? fenceProblem(fence.code, fence.mark, catalog, snippet) : "the fence is not an include of a tested example: no <!-- example: <id> <lang> --> marker on the line before it";
    if (problem) check.findings.push(fenceFinding({ file: fence.file, line: fence.line, detail: problem, excerpt }));
    else check.included += 1;
  }
  return check;
}

/* -------------------------------------------------------------- the docs subject's runner */

export type FenceRun = { outcome: Outcome; records: EvidenceRecord[]; ms: number } | { failed: "load-failed" | "no-binding" | "toolchain-missing"; detail: string };

export interface FenceRunner {
  /** Runs the example a fence includes on the session, in the call's window. */
  run(code: string, include: { id: string; lang: string }, call: Pick<SubjectCall, "callId" | "script">): Promise<FenceRun>;
  close(): Promise<void>;
}

/**
 * The check session as the recording server a driver expects. The check's target answers, so a driver's script is
 * not loaded; the window is the call's, and the records it ends with are kept for the subject's result. The session
 * URL already carries the contract's base path.
 */
function sessionServer(session: ProxySession): { server: RecordingServer; open(call: Pick<SubjectCall, "callId" | "script">): void; records(): EvidenceRecord[] } {
  let call: Pick<SubjectCall, "callId" | "script"> | undefined;
  let records: EvidenceRecord[] = [];
  const server: RecordingServer = {
    get url() {
      return session.baseUrl;
    },
    get port() {
      return Number(new URL(session.baseUrl).port);
    },
    load: () => undefined,
    openWindow: () => {
      if (!call) throw new Error("no docs call is open");
      session.begin(call.callId, call.script);
    },
    closeWindow: async () => {
      records = await session.end();
      return records.map((record) => record.exchange);
    },
    exchanges: () => records.map((record) => record.exchange),
    unmatched: () => [],
    reset: () => undefined,
    close: async () => undefined,
  };
  return {
    server,
    open(next) {
      call = next;
      records = [];
    },
    records: () => records,
  };
}

/** The runner of the docs subject (src/subjects/docs.ts) for a kit with examples/catalog.yaml. Opens the kit on its first fence. */
export function fenceRunner(kitDir: string, deps: Pick<SubjectDeps, "session" | "runtime" | "scratch" | "goCacheDir"> & { credential: string }): FenceRunner {
  const { server, open, records } = sessionServer(deps.session);
  let opened: { kit: ParityKit; cases: Map<string, ParityCase>; refused: Map<string, string> } | { failed: string } | undefined;
  const drivers = new Map<Exclude<ParitySurface, "http">, Promise<Driver>>();
  const kitOf = () => {
    if (!opened) {
      try {
        const kit = openParityKit(kitDir);
        opened = { kit, ...casesFromCatalog(kit.catalog, kit.contract, kit.basePath) };
      } catch (error) {
        opened = { failed: error instanceof Error ? error.message : String(error) };
      }
    }
    return opened;
  };
  const driverOf = (surface: Exclude<ParitySurface, "http">, kit: ParityKit, cases: readonly ParityCase[]): Promise<Driver> => {
    let found = drivers.get(surface);
    if (!found) {
      // The session URL carries the base path already.
      const context: DriverContext = { kit: { ...kit, basePath: "" }, server, credential: deps.credential, scratch: join(deps.scratch, surface), goCacheDir: deps.goCacheDir };
      const planOf = async (): Promise<HostPlan> => {
        if (surface === "go") return goPlan(kit, await goExampleProgram(kit, join(deps.scratch, "go-build"), deps.goCacheDir), deps.credential);
        if (surface === "cli") return cliPlan(kit, deps.credential);
        if (surface === "mcp") return mcpPlan(kit, deps.credential);
        return adapterPlan(kit, surface, deps.credential);
      };
      found = planOf().then((plan) => hostDriver(context, plan, cases));
      drivers.set(surface, found);
    }
    return found;
  };

  return {
    async run(code, include, call) {
      const surface = FENCE_SURFACE[include.lang];
      if (!surface) return { failed: "no-binding", detail: `parity runs no ${include.lang} example` };
      const ready = kitOf();
      if ("failed" in ready) return { failed: "load-failed", detail: ready.failed };
      const problem = fenceProblem(code, { kind: "example", ...include }, ready.kit.catalog, ready.kit.snippet);
      if (problem) return { failed: "no-binding", detail: `${problem} (LS-PARITY-FENCE)` };
      const example = ready.cases.get(include.id);
      if (!example) return { failed: "no-binding", detail: `parity makes no case of ${include.id}: ${ready.refused.get(include.id) ?? "the catalog does not hold it"}` };
      let driver: Driver;
      try {
        driver = await driverOf(surface, ready.kit, [...ready.cases.values()]);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return { failed: error instanceof WirekitError && error.code === "toolchain-missing" ? "toolchain-missing" : "load-failed", detail };
      }
      open(call);
      const result = await driver.run(call.callId, example);
      if (result.kind === "ran") return { outcome: result.outcome, records: records(), ms: result.ms };
      if (result.kind === "not-run") return { failed: "toolchain-missing", detail: result.detail };
      return { failed: result.kind === "excluded" ? "no-binding" : "load-failed", detail: result.detail };
    },
    async close() {
      for (const pending of drivers.values()) await (await pending.catch(() => undefined))?.close();
    },
  };
}
