// docs page rows: N1 (every user-visible name is the API's brand, no generator name), DOC1
// (quickstart that installs by registry name, authenticates via env, one real call), DOC4 (a
// per-method reference with examples), AG4 (a runnable MCP server plus a copy-paste client config),
// V2 (a changelog built from the change).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { requestHeader } from "../../core/wire.js";
import type { EvidenceRef } from "../../core/types.js";
import { noServer } from "../mcp/shape.js";
import { helpText, httpToolsList, startHttp, withMcp } from "../mcp/support.js";
import { ref } from "./refs.js";
import { fences, importLine, tscCheck, tsPackage } from "./support.js";

const GENERATORS = ["lockstep", "stainless", "speakeasy", "fern", "openapi-generator", "openapi generator", "swagger-codegen", "autorest", "kiota"];
const GENERATOR = new RegExp(`\\b(${GENERATORS.map((name) => name.replace(/[-\s]/g, "[-\\s]")).join("|")})\\b`, "i");
const GENERATOR_ENV = /\b(LOCKSTEP|STAINLESS|SPEAKEASY|FERN|KIOTA|AUTOREST)_[A-Z0-9_]+\b/g;
const ATTRIBUTION = /\b(generated|built|made|created)\b[^\n.]*\b(by|with|using)\b/i;

/** User-facing docs and config a reader or their customers see (not maintainer-only files). */
function userDocs(root: string): string[] {
  return listFiles(root).filter((file) => {
    if (file.startsWith("dist/") || file.includes("node_modules")) return false;
    if (/^(MAINTAINING|CONTRIBUTING|CHANGELOG|AGENTS)\.md$/i.test(file)) return false;
    return /\.(md|txt)$/i.test(file) && !file.includes("/");
  });
}

export const n1 = defineCriterion({
  id: "docs/N1",
  area: "docs",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/RequestSender.ts", 522, "the product's own user agent"), ref.openai("src/client.ts", 557, "OPENAI_API_KEY")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python ? true : { na: "the subject ships no SDK to name" };
  },
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const hits: string[] = [];
    // The worst leak: a generator-named env var or name in the README or another user doc, which a
    // user copies into their own code. Those are hard failures.
    for (const file of userDocs(ctx.subject.root)) {
      const text = readFileSync(join(ctx.subject.root, file), "utf8");
      const lines = text.split("\n");
      for (const [index, line] of lines.entries()) {
        if (GENERATOR.test(line) && !ATTRIBUTION.test(line) && !/spec|description|reference environment/i.test(line)) hits.push(`${file}:${index + 1} name`);
        for (const match of line.matchAll(GENERATOR_ENV)) hits.push(`${file}:${index + 1} ${match[0]}`);
      }
    }
    // User agent on the wire names the product, not the generator.
    let ua: string | undefined;
    if (ctx.has("ts") && (ctx.role("get") ?? ctx.role("list"))) {
      const role = (ctx.role("get") ?? ctx.role("list"))!;
      const worker = await ctx.worker("ts");
      const result = await worker.call(role.opKey, role.args, "call", { script: { steps: [{ match: role.match, respond: [role.ok()] }] } });
      ua = result.wire[0] ? requestHeader(result.wire[0]!, "user-agent") : undefined;
      if (ua && GENERATOR.test(ua)) hits.push(`User-Agent ${ua}`);
      evidence.push({ kind: "wire", summary: `User-Agent on the wire: ${ua ?? "none"}` });
    }
    // A softer leak: the generator's env names only in config code a user edits (the MCP module).
    const configText = ["mcp.ts", "cli.ts"].map((file) => (existsSync(join(ctx.subject.root, file)) ? readFileSync(join(ctx.subject.root, file), "utf8") : "")).join("\n");
    const configEnv = [...new Set([...configText.matchAll(GENERATOR_ENV)].map((match) => match[0]))];
    evidence.push({ kind: "result", summary: `generator leaks in docs and the user agent: ${hits.length}${hits.length ? ` (${hits.slice(0, 4).join(", ")})` : ""}; in config modules: ${configEnv.join(", ") || "none"}` });
    if (hits.length) return ctx.fail(`the generator's name or env var reaches ${hits.length} user-visible places (${hits.slice(0, 4).join(", ")})`, evidence);
    if (configEnv.length) return ctx.partial(`user docs and the user agent are branded, but config code names the generator env vars ${configEnv.join(", ")}`, evidence);
    return ctx.pass("every user-visible name is the API's brand, in docs, the user agent and config", evidence);
  },
  redFixtures: [
    {
      id: "generator-env-in-readme",
      describe: "the README tells users to set a generator-named env var",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["README.md"], /HARBOR_API_KEY/g, "LOCKSTEP_TOKEN", "the README names the generator's env var"));
      },
    },
  ],
});

/** The README and its install section. */
function readme(root: string): { file: string; text: string } | undefined {
  const file = listFiles(root).find((name) => /^readme\.md$/i.test(name));
  return file ? { file, text: readFileSync(join(root, file), "utf8") } : undefined;
}

export const doc1 = defineCriterion({
  id: "docs/DOC1",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 11, "install, env, one call in a few lines"), ref.stripe("README.md", 1, "quickstart")],
  applies(ctx) {
    if (!ctx.subject.manifest?.packages.ts) return { na: "the subject ships no TypeScript SDK for a quickstart" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no simple call for a quickstart" };
  },
  async run(ctx) {
    const doc = readme(ctx.subject.root);
    if (!doc) return ctx.fail("the kit ships no README");
    const all = fences(doc.text);
    const install = all.find((fence) => (fence.lang === "bash" || fence.lang === "sh" || fence.lang === "shell") && /\b(npm|pnpm|yarn|pip|pip3)\s+(install|add)\b/.test(fence.code));
    const tsFence = all.find((fence) => (fence.lang === "ts" || fence.lang === "typescript") && (fence.tag === "setup" || /new\s+\w*Client/.test(fence.code)));
    const name = ctx.subject.manifest?.packages.ts?.name;
    const byRegistry = install ? !/\/|\.\.?\//.test((/(install|add)\s+(\S+)/.exec(install.code)?.[2] ?? "")) : false;
    const envAuth = tsFence ? /process\.env/.test(tsFence.code) : false;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `install fence: ${install ? install.code.trim().split("\n")[0] : "none"}; first client block ${tsFence ? `${tsFence.code.trim().split("\n").length} lines` : "none"}, env auth ${envAuth}` }];
    if (!install || !tsFence) return ctx.fail(`${!install ? "no install command" : "no TypeScript quickstart block"} in the README`, evidence);
    // The quickstart block strict-compiles against the shipped SDK (imported by its absolute entry,
    // so tsc resolves the kit's own declarations without the package being installed).
    const pkg = tsPackage(ctx.subject);
    let compiles: { ok: boolean; output: string } | undefined;
    if (pkg) {
      const line = importLine(ctx.subject)!;
      let snippet = tsFence.code.includes("import") ? tsFence.code : `${line}\n${tsFence.code}`;
      if (name) snippet = snippet.replace(new RegExp(`from (["'])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`, "g"), `from ${JSON.stringify(pkg.entry)}`);
      snippet = snippet.replace(new RegExp(`from (["'])${pkg.clientExport.replace(/Client$/, "").toLowerCase()}\\1`, "g"), `from ${JSON.stringify(pkg.entry)}`);
      compiles = await tscCheck(ctx.scratch, pkg.dir, { "quickstart.ts": snippet });
      evidence.push({ kind: "typecheck", summary: `the quickstart block strict-compiles: ${compiles.ok ? "yes" : `no (${compiles.output.split("\n").find((out) => /error TS/.test(out)) ?? ""})`}` });
    }
    const gaps = [...(byRegistry ? [] : ["install is from a local path, not a registry name"]), ...(envAuth ? [] : ["the first block does not read the credential from the environment"]), ...(compiles && !compiles.ok ? ["the quickstart block does not strict-compile"] : [])];
    if (compiles && !compiles.ok) return ctx.fail(gaps.join("; "), evidence);
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("the quickstart installs by registry name, authenticates from the environment and its first block compiles", evidence);
  },
  redFixtures: [
    {
      id: "broken-quickstart",
      describe: "the README quickstart calls a method that does not exist",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", "const client = new HarborClient({", "const client = new HarborClient({ benchNotAnOption: client.noSuchMethodAtAll(),", "break the quickstart so it does not compile"));
      },
    },
  ],
});

const PLACEHOLDER = /\{\s*\.\.\.\s*\}|["']string["']|["']\w+_1["']|<[a-z_]+>/i;

export const doc4 = defineCriterion({
  id: "docs/DOC4",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("api.md", 43, "method, route, params, return, example"), ref.stripe("README.md", 1, "per-method docs with realistic values")],
  applies(ctx) {
    return ctx.subject.manifest?.operations.length ? true : { na: "the API has no operations to document" };
  },
  async run(ctx) {
    const root = ctx.subject.root;
    const apiMd = existsSync(join(root, "api.md")) ? readFileSync(join(root, "api.md"), "utf8") : "";
    const refDir = join(root, "reference");
    const refText = existsSync(refDir) ? listFiles(refDir).filter((file) => file.endsWith(".md")).map((file) => readFileSync(join(refDir, file), "utf8")).join("\n") : "";
    if (!apiMd && !refText) return ctx.fail("the kit ships no api.md or reference pages");
    const operations = ctx.subject.manifest!.operations;
    const docText = `${apiMd}\n${refText}`;
    let documented = 0;
    const missing: string[] = [];
    for (const row of operations) {
      const [method, path] = row.key.split("#")[0]!.split(" ");
      const names = [row.docs ? `${row.docs.resource}.${row.docs.method}` : undefined, row.ts?.kind === "ts" ? row.ts.path.join(".") : undefined, `${method} ${path}`].filter((name): name is string => Boolean(name));
      if (names.some((name) => docText.includes(name) || docText.includes(path!))) documented += 1;
      else missing.push(row.key);
    }
    // Example coverage and placeholder lint over the reference fences.
    const refFences = fences(refText);
    const exampleLangs = new Set(refFences.map((fence) => fence.lang));
    const placeholders = refFences.filter((fence) => /^(ts|typescript|python|py|go|bash|sh|json)$/.test(fence.lang) && PLACEHOLDER.test(fence.code)).length;
    const evidence: EvidenceRef[] = [
      { kind: "file", summary: `${documented}/${operations.length} operations have a reference entry; example languages ${[...exampleLangs].join(", ") || "none"}; ${refFences.length} reference fences, ${placeholders} with placeholder values` },
      ...(missing.length ? [{ kind: "text" as const, summary: `undocumented: ${missing.slice(0, 5).join(", ")}` }] : []),
    ];
    if (documented < operations.length) return ctx.fail(`${operations.length - documented} of ${operations.length} operations have no reference entry`, evidence);
    if (!refFences.length) return ctx.partial("every operation is listed, but the reference pages carry no example code", evidence);
    if (placeholders) return ctx.partial(`every operation is documented with examples, but ${placeholders} fences use placeholder values ({ ... }, "string", name_1)`, evidence);
    return ctx.pass(`all ${operations.length} operations have a reference entry with example code and realistic values`, evidence);
  },
  redFixtures: [
    {
      id: "undocumented-operations",
      describe: "the reference pages and api.md are emptied, so operations have no entry",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          writeFile("api.md", "# Harbor API reference\n", "api.md lists no operations"),
          replaceInFiles(["reference/*.md"], /[\s\S]+/, "# reference\n", "blank the reference pages"),
        );
      },
    },
  ],
});

export const ag4 = defineCriterion({
  id: "docs/AG4",
  area: "docs",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("README.md", 444, "--toolsets, --read-only"), ref.stripe("README.md", 20, "hosted MCP config")],
  applies: noServer,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    // The server starts over stdio and lists tools.
    let stdioTools = 0;
    try {
      stdioTools = await withMcp(ctx, {}, async (session) => (await session.tools()).length);
    } catch (error) {
      return ctx.fail(`the MCP server does not start over stdio: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`);
    }
    if (!stdioTools) return ctx.fail("the MCP server lists no tools over stdio");
    const help = await helpText(ctx);
    // Streamable HTTP, auth from env, tool filters, read-only mode.
    const http = await startHttp(ctx, help);
    let httpOk = false;
    if (http !== "no-option" && !("failed" in http)) {
      try {
        httpOk = (await httpToolsList(http)).ok;
      } finally {
        await http.close();
      }
    }
    const filters = /--tools\b/.test(help) || /--toolsets\b/.test(help);
    const readOnly = /--read-only\b/.test(help);
    const envAuth = ctx.subject.manifest?.env.mcp?.credential;
    // A copy-paste client config in the README or an MCP doc.
    const docs = listFiles(ctx.subject.root).filter((file) => !file.includes("/") && /\.md$/i.test(file));
    const docText = docs.map((file) => readFileSync(join(ctx.subject.root, file), "utf8")).join("\n");
    const config = /"mcpServers"\s*:/.test(docText) || /claude mcp add/.test(docText);
    evidence.push({ kind: "result", summary: `stdio tools ${stdioTools}, HTTP ${httpOk ? "lists tools" : http === "no-option" ? "not documented" : "failed"}, filters ${filters}, --read-only ${readOnly}, env credential ${envAuth ?? "none"}, client config in docs ${config}` });
    const gaps = [...(httpOk ? [] : ["no working Streamable HTTP transport"]), ...(filters ? [] : ["no --tools/--toolsets filter"]), ...(readOnly ? [] : ["no --read-only mode"]), ...(envAuth ? [] : ["the server takes no credential from the environment"]), ...(config ? [] : ["no copy-paste client config in the README or MCP doc"])];
    if (!config && !filters && !readOnly) return ctx.fail("the kit ships no runnable, documented MCP server", evidence);
    if (gaps.length) return ctx.partial(`the MCP server runs over stdio (${stdioTools} tools); ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the MCP server runs over stdio and HTTP, reads its credential from the environment, has --tools and --read-only, and a copy-paste client config ships`, evidence);
  },
  redFixtures: [
    {
      id: "no-client-config",
      describe: "the MCP server bin exits at start, so no client config can run it",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("bin/harbor-mcp.mjs", "#!/usr/bin/env node\nprocess.stderr.write('bench: no server\\n');\nprocess.exit(1);\n", "the MCP server does not start"));
      },
    },
  ],
});

export const pageCriteria = [n1, doc1, doc4, ag4];
