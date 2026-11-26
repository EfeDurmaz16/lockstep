/**
 * Probes that read a generated kit through the tools a user has (design-pr6 6.8 class b): the TypeScript
 * compiler over a consumer file that imports the kit, Python importing the generated package, and the
 * kit's surface manifest. Nothing here reads the text of an emitted SDK file.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { pythonArgv } from "../../src/python-floor.js";
import { strictTypeErrors } from "../../src/typecheck.js";
import { writeGenerated } from "../../src/write.js";
import { runAsync } from "./run-async.js";

/** Write a kit's files to a fresh folder. */
export function writeKit(files: Readonly<Record<string, string>>, label = "kit"): string {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-probe-${label}-`));
  writeGenerated(dir, { ...files });
  return dir;
}

/**
 * Strict tsc over a consumer file at the kit root (it imports `./sdk/index.ts`). Returns the diagnostics as
 * `line: message` rows, so an expectation of `[]` means the consumer compiles against the kit.
 */
export function tsProbe(dir: string, source: string, name = "probe.ts"): string[] {
  writeFileSync(join(dir, name), source);
  const errors = strictTypeErrors(dir, [name]);
  if (!errors) throw new Error("node types must be installed for this suite");
  return errors.map((row) => `${row.file}:${row.line} ${row.message}`);
}

/**
 * The doc comment a TypeScript editor shows for `member` of the exported type `typeName` (what quick info reads),
 * through the compiler's checker over the kit's `sdk/index.ts`.
 */
export function tsMemberDoc(dir: string, typeName: string, member: string): string | undefined {
  const program = ts.createProgram([join(dir, "sdk/index.ts")], {
    allowImportingTsExtensions: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true, strict: true, target: ts.ScriptTarget.ES2022, types: [],
  });
  const checker = program.getTypeChecker();
  const entry = program.getSourceFile(join(dir, "sdk/index.ts"));
  const module = entry && checker.getSymbolAtLocation(entry);
  if (!module) return undefined;
  const exported = checker.getExportsOfModule(module).find((symbol) => symbol.name === typeName);
  if (!exported) return undefined;
  const resolved = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  const property = checker.getDeclaredTypeOfSymbol(resolved).getProperty(member);
  return property ? ts.displayPartsToString(property.getDocumentationComment(checker)) : undefined;
}

/**
 * Run a Python script with the kit's `src` folder on the path (the generated package, imported as a user
 * imports it). The script prints one JSON value; that value is returned.
 */
export async function pyProbe(dir: string, script: string, env: Readonly<Record<string, string>> = {}): Promise<unknown> {
  // Asynchronous: the script may call a server that runs in this process.
  const { command, args } = pythonArgv(undefined, true);
  // --no-project: the kit's pyproject is not installed anywhere; the package is read from src/ as it is.
  const ran = await runAsync(command, [args[0]!, "--no-project", ...args.slice(1), "-c", script], {
    cwd: dir,
    env: { ...process.env, PYTHONPATH: join(dir, "src"), ...env },
    timeoutMs: 180_000,
  });
  if (ran.status !== 0) throw new Error(`python exited ${ran.status}\n${ran.stdout}\n${ran.stderr}`);
  const last = ran.stdout.trim().split("\n").at(-1) ?? "";
  return JSON.parse(last) as unknown;
}

export interface ManifestOperation {
  readonly key: string;
  readonly operationId?: string;
  readonly ts?: { readonly path: readonly string[] };
  readonly python?: { readonly path: readonly string[] };
  readonly go?: { readonly service: string; readonly method: string };
}

/** The operations of the kit's surface-manifest.v2.json. */
export function manifestOperations(files: Readonly<Record<string, string>>): ManifestOperation[] {
  const text = files["surface-manifest.v2.json"];
  if (!text) throw new Error("the kit has no surface-manifest.v2.json");
  return (JSON.parse(text) as { operations: ManifestOperation[] }).operations;
}

/** The type names the kit's surface-contract.json lists, per language. */
export function contractTypeNames(files: Readonly<Record<string, string>>, target: "ts" | "python" | "go"): Set<string> {
  const text = files["surface-contract.json"];
  if (!text) throw new Error("the kit has no surface-contract.json");
  const types = (JSON.parse(text) as { types: { names: Partial<Record<string, string>> }[] }).types;
  return new Set(types.map((row) => row.names[target]).filter((name): name is string => Boolean(name)));
}

/**
 * Run a TypeScript module at the kit root with node's type stripping (the kit imports `./sdk/index.ts` as a user
 * of the source does). The module prints one JSON value; that value is returned.
 */
export async function tsRun(dir: string, source: string, name = "probe-run.mts"): Promise<unknown> {
  writeFileSync(join(dir, name), source);
  const ran = await runAsync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(dir, name)], { cwd: dir, timeoutMs: 120_000 });
  if (ran.status !== 0) throw new Error(`node exited ${ran.status}\n${ran.stdout}\n${ran.stderr}`);
  const last = ran.stdout.trim().split("\n").at(-1) ?? "";
  return JSON.parse(last) as unknown;
}

export interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A loopback HTTP server that records every request and answers each with `answer` (JSON, 200 by default). */
export async function recordingServer(answer: (request: Recorded) => { status?: number; json?: unknown } = () => ({ json: {} })): Promise<{ url: string; requests: Recorded[]; close(): Promise<void> }> {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; });
    req.on("end", () => {
      const recorded: Recorded = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(recorded);
      const reply = answer(recorded);
      res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.json ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
