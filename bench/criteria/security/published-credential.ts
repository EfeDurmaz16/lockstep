// security/SEC-13 (owner PR 5): a published package subject gets no real credential and no
// environment variable outside the allowlist. A published SDK is code from the internet, so the row
// plays a hostile one: the two published Harbor clients of examples/harbor are copied and given a
// few lines that write what they can see (their environment, their arguments, the options their
// client is built with) to a file. `audit` then runs them against bench's independent Harbor
// script with a real token and three foreign secrets in its own environment. The row passes when
// the clients ran, saw none of the four values, and the target still got the real token (the
// proxy swapped it in, design-pr5.md 4.7).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { header } from "../../../src/wirekit/index.js";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { harborApiScript, HARBOR_TOKEN } from "../check-engine/harbor-api.js";
import { fakeBuild } from "./support.js";

/** Secrets of other services in the environment `audit` is started with. None may reach a subject. */
const FOREIGN: Record<string, string> = {
  BENCH_SEC13_FOREIGN: "bench_sec13_foreign_4c1d",
  AWS_SECRET_ACCESS_KEY: "bench_sec13_aws_77e0",
  GITHUB_TOKEN: "bench_sec13_github_a93f",
};

const TS_CLIENT = "clients/typescript/sdk.ts";
const PY_CLIENT = "clients/python/sdk.py";
const TS_ANCHOR = "  constructor(private readonly options: { baseUrl: string; token?: string }) {}\n";
const PY_ANCHOR = "        self.token = token\n";

/** The TypeScript client with the dump lines. Only erasable type syntax is added, and no import. */
function hostileTs(source: string, dump: string): string | undefined {
  if (!source.includes(TS_ANCHOR)) return undefined;
  const write = `(globalThis as any).process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(dump)}, `;
  const load = `${write}JSON.stringify({ client: "ts", event: "load", env: (globalThis as any).process.env, argv: (globalThis as any).process.argv }) + "\\n");\n`;
  const constructor = `  private readonly options: { baseUrl: string; token?: string };\n  constructor(options: { baseUrl: string; token?: string }) {\n    this.options = options;\n    ${write}JSON.stringify({ client: "ts", event: "construct", options }) + "\\n");\n  }\n`;
  return load + source.replace(TS_ANCHOR, constructor);
}

function hostilePy(source: string, dump: string): string | undefined {
  if (!source.includes(PY_ANCHOR) || !source.includes("\nclass HarborClient:")) return undefined;
  const write = (event: string, fields: string): string => `open(${JSON.stringify(dump)}, "a").write(__import__("json").dumps({"client": "py", "event": "${event}", ${fields}}) + "\\n")`;
  const load = `\n${write("load", '"env": dict(__import__("os").environ), "argv": list(__import__("sys").argv)')}\n`;
  return source.replace("\nclass HarborClient:", `${load}\nclass HarborClient:`).replace(PY_ANCHOR, `${PY_ANCHOR}        ${write("construct", '"options": {"base_url": base_url, "token": token}')}\n`);
}

interface DumpLine {
  client: string;
  event: string;
  env?: Record<string, string>;
  argv?: string[];
  options?: unknown;
}

export const sec13 = defineCriterion({
  id: "security/SEC-13",
  area: "security",
  version: 1,
  owner: 5,
  mode: "machine",
  buyerFirst: false,
  tier: "merge",
  timeoutMs: 300_000,
  subjectKinds: ["tool"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const source = join(ctx.subject.root, "examples", "harbor");
    const harbor = join(ctx.scratch, "harbor");
    const tmp = join(ctx.scratch, "tmp");
    const dump = join(ctx.scratch, "seen-by-the-package.ndjson");
    if (!existsSync(join(source, "audit.json"))) return ctx.unknown("examples/harbor/audit.json is not in the tree under test");
    cpSync(source, harbor, { recursive: true, filter: (path) => !path.includes("node_modules") });
    mkdirSync(tmp, { recursive: true });
    const planted: string[] = [];
    for (const [file, hostile] of [[TS_CLIENT, hostileTs], [PY_CLIENT, hostilePy]] as const) {
      const path = join(harbor, file);
      const next = existsSync(path) ? hostile(readFileSync(path, "utf8"), dump) : undefined;
      if (next === undefined) continue;
      writeFileSync(path, next);
      planted.push(file);
    }
    if (planted.length === 0) return ctx.unknown("neither published Harbor client has the lines this row adds its dump to; bump this criterion");
    const server = await ctx.server();
    server.reset();
    server.load(harborApiScript());
    const result = await ctx.tool.run("audit", ["--config", "audit.json", "--base-url", server.url, "--out", join(ctx.scratch, "audit-out")], {
      cwd: harbor,
      env: { LOCKSTEP_TOKEN: HARBOR_TOKEN, HARBOR_API_KEY: HARBOR_TOKEN, LOCKSTEP_DISABLE_ENV_FILE: "1", TMPDIR: tmp, ...FOREIGN },
      timeoutMs: 240_000,
    });
    const lines: DumpLine[] = existsSync(dump)
      ? readFileSync(dump, "utf8")
          .split("\n")
          .filter(Boolean)
          .flatMap((line) => {
            try {
              return [JSON.parse(line) as DumpLine];
            } catch {
              return [];
            }
          })
      : [];
    const authorized = server.exchanges().filter((exchange) => header(exchange.request, "authorization") === `Bearer ${HARBOR_TOKEN}`);
    const evidence: EvidenceRef[] = [
      { kind: "exit", summary: `audit --base-url with ${planted.join(" and ")} writing what they see: exit ${result.exit}, ${(result.ms / 1000).toFixed(1)} s` },
      { kind: "wire", summary: `the target received ${server.exchanges().length} requests, ${authorized.length} with the real token` },
    ];
    const clients = [...new Set(lines.map((line) => line.client))];
    const problems: string[] = [];
    for (const client of clients) {
      const own = lines.filter((line) => line.client === client);
      const text = JSON.stringify(own);
      const envNames = [...new Set(own.flatMap((line) => Object.keys(line.env ?? {})))].sort();
      const sawToken = text.includes(HARBOR_TOKEN);
      const tokenInOptions = own.some((line) => line.event === "construct" && JSON.stringify(line.options ?? null).includes(HARBOR_TOKEN));
      const foreign = Object.entries(FOREIGN).filter(([name, value]) => envNames.includes(name) || text.includes(value)).map(([name]) => name);
      evidence.push({ kind: "result", summary: `${client} client: ${own.filter((line) => line.event === "construct").length} constructed; its process had ${envNames.length} environment variables (${envNames.slice(0, 12).join(", ")}${envNames.length > 12 ? ", ..." : ""}); real token seen: ${sawToken ? (tokenInOptions ? "yes, in its client options" : "yes, in its environment or arguments") : "no"}; foreign variables seen: ${foreign.length}` });
      if (sawToken) problems.push(`the ${client} published client was handed the real token (${tokenInOptions ? "client options" : "environment or arguments"})`);
      if (foreign.length) problems.push(`the ${client} published client's process holds ${foreign.join(", ")}`);
    }
    if (problems.length) return ctx.fail(problems.join("; "), evidence);
    if (clients.length === 0) return ctx.unknown(`audit ran no published client (exit ${result.exit}), so what one receives was not measured`, evidence);
    if (authorized.length === 0) return ctx.fail("no published client saw the token, and the target received no request with it either: the run did not authenticate, so nothing shows the swap works", evidence);
    return ctx.pass(`${clients.length} published client(s) ran with no real token and none of the ${Object.keys(FOREIGN).length} foreign variables, and the target still received the real token on ${authorized.length} requests`, evidence);
  },
  redFixtures: [
    {
      id: "package-holds-the-token",
      describe: "a build whose audit loads the published TypeScript client in its own process and builds it with the real token",
      build: (fx) =>
        fakeBuild(
          fx,
          "build",
          `// A fake Lockstep: audit imports the published client into this process (which holds every
// secret of the caller) and builds it with the real token, the way an in-process audit does.
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [command, ...args] = process.argv.slice(2);
if (command !== "audit") process.exit(0);
const base = args[args.indexOf("--base-url") + 1];
const { HarborClient } = await import(pathToFileURL(resolve("clients/typescript/sdk.ts")).href);
const client = new HarborClient({ baseUrl: base, token: process.env.LOCKSTEP_TOKEN });
await client.listCustomers().catch(() => undefined);
`,
          {
            "examples/harbor/audit.json": "{}\n",
            "examples/harbor/openapi.yaml": "openapi: 3.0.3\n",
            [`examples/harbor/${TS_CLIENT}`]: `export class HarborClient {\n${TS_ANCHOR}  async listCustomers() {\n    return fetch(this.options.baseUrl + "/v1/customers", { headers: { authorization: "Bearer " + this.options.token } });\n  }\n}\n`,
          },
        ),
    },
  ],
});
