import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { customerTemplateDir } from "./project.js";
import { discoverSpec, isEmptySpec, relativeSpecPath, SPEC_DIRS, type SpecCandidate, type SpecDiscovery } from "./spec-discovery.js";
import { unsupportedFormatMessage } from "./spec-format.js";

export interface InitResult {
  yaml: string;
  written: string[];
  skipped: string[];
  authRequired: boolean;
  /** What discovery found. `discovery.chosen` undefined means init wrote the stub. */
  discovery: SpecDiscovery;
  /** True when no spec was found and api.spec names the placeholder. */
  stub: boolean;
  /**
   * Set when nothing readable was found but a file looks like the API's spec and
   * does not parse. api.spec names it: the user's file, not a placeholder.
   */
  broken?: SpecCandidate;
  specRel: string;
  name: string;
  baseUrl?: string;
}

const IF_MISSING = ["openapi.yaml", "scenarios/proposed.yaml"] as const;

const ADAPTER_TS = `// Empty adapter. Wire a published TypeScript SDK here before lockstep audit.
`;

const ADAPTER_PY = `# Empty adapter. Wire a published Python SDK here before lockstep audit.
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function specHints(specPath: string): { title?: string; server?: string; authRequired: boolean } {
  if (!existsSync(specPath)) return { authRequired: false };
  try {
    const text = readFileSync(specPath, "utf8");
    const raw = specPath.endsWith(".json") || text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
    if (!isRecord(raw)) return { authRequired: false };
    const info = isRecord(raw.info) ? raw.info : {};
    const title = typeof info.title === "string" && info.title.trim() ? info.title.trim() : undefined;
    const first = Array.isArray(raw.servers) && isRecord(raw.servers[0]) ? raw.servers[0].url : undefined;
    const server = typeof first === "string" && first.trim() ? first.trim() : undefined;
    const security = Array.isArray(raw.security) && raw.security.some((entry) => isRecord(entry) && Object.keys(entry).length > 0);
    const paths = isRecord(raw.paths) ? Object.values(raw.paths) : [];
    const operationSecurity = paths.some((path) =>
      isRecord(path) && Object.values(path).some((operation) =>
        isRecord(operation) &&
        Array.isArray(operation.security) &&
        operation.security.some((entry) => isRecord(entry) && Object.keys(entry).length > 0),
      ),
    );
    return { title, server, authRequired: security || operationSecurity };
  } catch {
    return { authRequired: false };
  }
}

function kitYaml(specRel: string, hints: { title?: string; server?: string; serverNote?: string; authRequired: boolean; stub: boolean }): string {
  const name = hints.title ?? "API";
  const base = hints.server
    ? `  baseUrl: ${JSON.stringify(hints.server)}\n`
    : hints.serverNote
      ? `  # Fill api.baseUrl: the spec's ${hints.serverNote} is not an absolute URL.\n`
      : "  # Fill api.baseUrl if the spec has no servers.\n";
  const auth = hints.authRequired ? "  tokenEnv: LOCKSTEP_TOKEN\n" : "";
  const stub = hints.stub
    ? "  # init found no spec. check, audit and trust refuse a stub (exit 2).\n  # Point api.spec at your real spec and delete this line.\n  stub: true\n"
    : "";
  return `# Kit project. Do not put secrets in this file.
${hints.authRequired ? "# Token comes from the environment named in api.tokenEnv.\n" : ""}

name: ${JSON.stringify(name)}

api:
  spec: ${specRel}
${base}${auth}${stub}

generate:
  out: ./generated

python:
  floor: "3.9"

evolve:
  before: ${specRel}
  after: ./openapi-next.yaml
  scenarios: ./scenarios/proposed.yaml

scenarios: ./scenarios/proposed.yaml
`;
}

function graphqlName(path: string): string {
  const stem = path.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "");
  const generic = /^(?:schema|api|graphql|sdl|index)$/i.test(stem);
  const source = generic ? dirname(path).replace(/^.*[\\/]/, "") : stem;
  const words = source.split(/[-_\s.]+/).filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1));
  return words.length ? `${words.join(" ")} API` : "API";
}

function hintsFrom(candidate: SpecCandidate): { title?: string; server?: string; serverNote?: string; authRequired: boolean } {
  return {
    title: candidate.title ?? (candidate.format === "graphql-sdl" ? graphqlName(candidate.path) : undefined),
    server: candidate.baseUrl,
    serverNote: candidate.serverNote,
    authRequired: candidate.authRequired,
  };
}

export function initProject(outYaml: string, options?: { force?: boolean }): InitResult {
  const destYaml = resolve(outYaml);
  const root = dirname(destYaml);
  if (existsSync(destYaml) && !options?.force) {
    throw new Error(`${destYaml} already exists. Pass --force to overwrite.`);
  }
  const template = customerTemplateDir();
  const written: string[] = [];
  const skipped: string[] = [];
  mkdirSync(join(root, "adapters"), { recursive: true });
  mkdirSync(join(root, "scenarios"), { recursive: true });
  const discovery = discoverSpec(root);
  const broken = discovery.chosen ? undefined : discovery.broken[0];
  const found = discovery.chosen ?? broken;

  for (const [rel, body] of [
    ["adapters/typescript.ts", ADAPTER_TS],
    ["adapters/python.py", ADAPTER_PY],
  ] as const) {
    const dest = join(root, rel);
    writeFileSync(dest, body);
    written.push(dest);
  }

  for (const rel of IF_MISSING) {
    const dest = join(root, rel);
    if (rel === "openapi.yaml" && found && !existsSync(dest)) {
      skipped.push(dest);
      continue;
    }
    if (existsSync(dest) && !options?.force) {
      skipped.push(dest);
      continue;
    }
    if (existsSync(dest) && options?.force && rel === "openapi.yaml") {
      skipped.push(dest);
      continue;
    }
    writeFileSync(dest, readFileSync(join(template, rel), "utf8"));
    written.push(dest);
  }

  const specRel = found ? relativeSpecPath(root, found.path) : "./openapi.yaml";
  const hints = found ? hintsFrom(found) : specHints(resolve(root, specRel));
  const stub = !found;
  writeFileSync(destYaml, kitYaml(specRel, { ...hints, stub }));
  written.push(destYaml);

  return {
    yaml: destYaml,
    written,
    skipped,
    authRequired: hints.authRequired,
    discovery,
    stub,
    ...(broken ? { broken } : {}),
    specRel,
    name: hints.title ?? "API",
    ...(hints.server ? { baseUrl: hints.server } : {}),
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function parseProblem(item: SpecCandidate, shown: string): string {
  return item.format === "openapi" || item.format === "swagger"
    ? `${shown} looks like ${item.label} but does not parse: ${item.parseError}`
    : `${shown} is named like a spec, but ${item.parseError}`;
}

export function formatInit(result: InitResult, cwd = process.cwd()): string {
  const rel = (path: string) => relative(cwd, path) || path;
  const lines: string[] = [];
  const chosen = result.discovery.chosen;
  const broken = result.broken;
  if (chosen) {
    const size = chosen.format === "graphql-sdl" ? "" : `, ${plural(chosen.operations, "operation")}`;
    lines.push(`Found ${chosen.label} spec: ${rel(chosen.path)} ("${result.name}"${size})`);
    if (isEmptySpec(chosen)) {
      lines.push("  It declares no operations yet. check, audit and trust have nothing to judge (exit 2) until it does.");
    }
    lines.push(`  name    ${result.name}`);
    lines.push(`  baseUrl ${result.baseUrl ?? (chosen.serverNote ? `not set: ${chosen.serverNote} is not an absolute URL` : "not set: the spec has no servers")}`);
    for (const other of result.discovery.others.slice(0, 5)) {
      lines.push(`  also found ${rel(other.path)} (${other.label}), not used. Edit api.spec to pick it.`);
    }
  } else if (broken) {
    lines.push(parseProblem(broken, rel(broken.path)));
    lines.push(`  api.spec points at it. Lockstep wrote no placeholder; fix ${rel(broken.path)} so it parses.`);
  } else {
    const looked = result.discovery.searched.filter((dir) => !SPEC_DIRS.some((sub) => dir.endsWith(`/${sub}`)));
    lines.push(result.discovery.empty.length
      ? "No OpenAPI, Swagger, or GraphQL spec with operations found."
      : "No OpenAPI, Swagger, or GraphQL spec found.");
    lines.push(`  looked in ${looked.map((dir) => relative(cwd, dir) || ".").join(", ")}, and in ${SPEC_DIRS.slice(0, 6).join("/, ")}/ ... inside each`);
  }
  for (const item of result.discovery.empty.slice(0, 5)) {
    lines.push(`  also found ${rel(item.path)} (${item.label}, 0 operations), not used: it declares no operations.`);
  }
  for (const item of result.discovery.broken.filter((entry) => entry !== broken).slice(0, 5)) {
    lines.push(`  ${parseProblem(item, rel(item.path))}`);
  }
  for (const item of result.discovery.unsupported.slice(0, 5)) {
    const [first, ...advice] = unsupportedFormatMessage(rel(item.path), { format: item.format, label: item.label, readable: false, evidence: "its contents" }).split("\n");
    lines.push(`  ${first}`);
    for (const line of advice.slice(1, 3)) lines.push(`    ${line}`);
  }
  if (result.stub) {
    lines.push("Wrote a placeholder spec (Customer API, 1 operation) and set api.stub: true.");
    lines.push("check, audit, and trust refuse the placeholder (exit 2) until api.spec names your real spec.");
  }
  lines.push(`wrote ${rel(result.yaml)}`);
  for (const path of result.written.filter((item) => item !== result.yaml)) {
    lines.push(`  ${rel(path)}`);
  }
  for (const path of result.skipped) {
    if (!existsSync(path)) continue;
    lines.push(`  kept ${rel(path)}`);
  }
  if (result.stub) {
    lines.push("Next: put your OpenAPI or GraphQL file in this folder and run lockstep init --force,");
    lines.push("  or set api.spec in lockstep.yaml and delete api.stub. To try the loop on the placeholder:");
  } else if (broken) {
    lines.push(`Next: fix ${rel(broken.path)}, then:`);
  } else {
    lines.push(`Next: ${result.baseUrl ? "" : "set api.baseUrl, "}${result.authRequired ? "set LOCKSTEP_TOKEN, " : ""}then:`);
  }
  lines.push("  lockstep inspect");
  lines.push("  lockstep generate");
  lines.push(result.stub ? "  lockstep check --allow-stub" : "  lockstep check");
  lines.push("Wire adapters/ to your published SDKs, then lockstep audit.");
  if (result.stub) lines.push(...NO_SPEC_NEXT);
  return `${lines.join("\n")}\n`;
}

/** The no-spec path, printed wherever a run ends without a spec (init with nothing to read, run on a docs page). */
export const NO_SPEC_NEXT: readonly string[] = [
  "No spec yet? Start from what the API already ships:",
  "  lockstep org <name>       facts about a company's SDKs, CLIs and MCP servers, from its GitHub org",
  "  lockstep fleet <sdk>...   compare published SDKs with each other and with the docs",
  "  lockstep recover          draft an OpenAPI file from SDKs, traffic or docs",
];
