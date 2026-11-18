// go-sdk agent-friendliness rows (owner PR 7). AG1: every Go file carries the generated-file header and
// the repo's AGENTS.md tells an agent how the Go SDK is regenerated and checked. AG2: each operation
// method's doc names its HTTP route, and the shipped surface manifest maps operations to Go symbols.
// AG3: an error carries the code, the offending param, a doc URL and a retryable answer as fields.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { parseOperationKey } from "../../../src/match/key.js";
import { errorRole, probeOnce } from "./errors.js";
import { ref } from "./refs.js";
import { bindingMethod, goBindingFor, goBindings, goModule, goReady } from "./support.js";

export const ag1 = defineCriterion({
  id: "go-sdk/AG1",
  area: "go-sdk",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("AGENTS.md", undefined, "most SDK source is generated; fix generated defects upstream and regenerate")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const source = ready.scan.files.filter((file) => !file.test);
    const headed = source.filter((file) => file.generated).length;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${headed} of ${source.length} Go files carry a generated-file header` }];
    if (headed < source.length) return ctx.fail(`${source.length - headed} Go files have no "Code generated ... DO NOT EDIT." header, so an agent cannot tell they are generated`, evidence);
    const agents = [join(ctx.subject.root, "AGENTS.md"), join(ready.mod.dir, "AGENTS.md")].filter(existsSync).map((path) => readFileSync(path, "utf8")).join("\n");
    const problems: string[] = [];
    if (!agents) problems.push("there is no AGENTS.md");
    else {
      if (!/\bgo\/|\bGo\b/.test(agents)) problems.push("AGENTS.md says nothing about the Go SDK");
      if (!/regenerat|generate/i.test(agents)) problems.push("AGENTS.md does not say how to regenerate");
      if (!/gofmt|go vet|go test|golangci/.test(agents)) problems.push("AGENTS.md names no Go gate to run");
    }
    if (problems.length) return ctx.partial(`every Go file is marked generated, but ${problems.join("; ")}`, evidence);
    return ctx.pass("every Go file is marked generated and AGENTS.md covers regenerating and checking the Go SDK", evidence);
  },
  redFixtures: [
    {
      id: "no-generated-header",
      describe: "the Go files lose their generated-file header",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/*.go"], /^\/\/ Code generated .* DO NOT EDIT\.\n/m, "", "strip the generated header"));
      },
    },
  ],
});

export const ag2 = defineCriterion({
  id: "go-sdk/AG2",
  area: "go-sdk",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.github("github/repos.go", 292, "//meta:operation GET /user/repos"), ref.anthropic("api.md", undefined, "every type and method indexed")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    let methods = 0;
    const unrouted: string[] = [];
    for (const { key, binding } of goBindings(ctx.subject)) {
      const decl = bindingMethod(ready.scan, ready.clientType, binding);
      if (!decl) continue;
      methods += 1;
      const parsed = parseOperationKey(key.split("#")[0]!);
      if (!parsed || !(decl.doc.includes(parsed.path) && decl.doc.toUpperCase().includes(parsed.method))) unrouted.push(`${binding.service}.${binding.method}`);
    }
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${methods - unrouted.length} of ${methods} operation methods name their route in the doc` }];
    if (methods === 0) return ctx.unknown("no binding resolved to a method", evidence);
    if (unrouted.length > methods / 2) return ctx.fail(`${unrouted.length} of ${methods} operation methods do not name their route: ${unrouted.slice(0, 3).join(", ")}`, evidence);
    const shipped = [join(ctx.subject.root, "surface-manifest.json")].filter(existsSync).map((path) => readFileSync(path, "utf8"))[0];
    const goInShipped = shipped ? /"go"\s*:/.test(shipped) : false;
    evidence.push({ kind: "file", summary: `the shipped surface-manifest.json ${shipped ? (goInShipped ? "maps Go symbols" : "has no Go entries") : "does not exist"}` });
    const problems: string[] = [];
    if (unrouted.length) problems.push(`${unrouted.length} methods do not name their route`);
    if (!goInShipped) problems.push("the shipped surface manifest has no Go entry per operation");
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`all ${methods} operation methods name their route and the shipped manifest maps them`, evidence);
  },
  redFixtures: [
    {
      id: "no-route-lines",
      describe: "operation docs drop their API route lines",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/*.go"], /^\/\/ API route: .*\n/gm, "", "drop the route lines"));
      },
    },
  ],
});

export const ag3 = defineCriterion({
  id: "go-sdk/AG3",
  area: "go-sdk",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("error.go", 390, "AdviceCode, Code, DocURL, Param, RequestLogURL, Type"), ref.openai("internal/apierror/apierror.go", 17, "Code, Message, Param, Type")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return errorRole(ctx) ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const role = errorRole(ctx)!;
    const binding = goBindingFor(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no Go binding for ${role.opKey}`);
    const base = role.error(422, { requestId: "req_bench_ag3" });
    const body = base.body && "json" in base.body && base.body.json && typeof base.body.json === "object" ? (base.body.json as Record<string, unknown>) : {};
    const rich = { ...base, body: { json: { ...body, code: "bench_invalid_field", param: "bench_param", doc_url: "https://docs.example.com/errors/bench" } } };
    const result = await probeOnce(ctx, ready, role, binding, [rich]);
    if ("error" in result) return ctx.unknown(result.error);
    if (result.setup) return ctx.unknown(result.setup);
    const fields = result.err?.fields ?? {};
    const values = Object.values(fields);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `422 with code, param and doc_url: ${Object.entries(fields).filter(([, value]) => value && value.length < 80).map(([name, value]) => `${name}=${value}`).join(", ").slice(0, 300)}; methods ${JSON.stringify(result.err?.methods ?? {})}` }];
    if (!result.err || result.err.asTypes.length === 0) return ctx.fail("a 422 is not a typed error to read fields from", evidence);
    const missing: string[] = [];
    if (!values.includes("bench_invalid_field")) missing.push("code");
    if (!values.includes("bench_param")) missing.push("param");
    if (!values.includes("https://docs.example.com/errors/bench")) missing.push("doc URL");
    if (!values.includes("req_bench_ag3")) missing.push("request ID");
    if (!("Retryable" in (result.err.methods ?? {})) && !Object.keys(fields).some((name) => /retryable/i.test(name))) missing.push("a retryable answer");
    if (missing.length >= 3) return ctx.fail(`the error lacks ${missing.join(", ")}`, evidence);
    if (missing.length) return ctx.partial(`the error lacks ${missing.join(", ")}`, evidence);
    return ctx.pass("the error carries the code, the param, the doc URL, the request ID and Retryable() as fields", evidence);
  },
  redFixtures: [
    {
      id: "fields-not-read",
      describe: "the error reads only the status, not the code, param or doc URL of the body",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFile("go/errors.go", '\tif e.Param == "" {\n\t\te.Param = text("param", "field", "parameter")\n\t}\n', "", "drop Param"),
          replaceInFile("go/errors.go", '\tif e.DocURL == "" {\n\t\te.DocURL = text("doc_url", "documentation_url", "docs_url", "help_url")\n\t}\n', "", "drop DocURL"),
          replaceInFile("go/errors.go", '\tif e.Code == "" {\n\t\te.Code = text("code", "error_code", "type", "error")\n\t}\n', "", "drop Code"),
        );
      },
    },
  ],
});

export const criteria = [ag1, ag2, ag3];
