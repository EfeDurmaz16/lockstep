// go-sdk naming rows. N1 (buyer-first): `go get` works. The module has a go.mod, the package is named
// after the product (never a generator), a v2+ release carries /vN, and an external consumer module
// that imports the path builds with the real toolchain.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { ref } from "./refs.js";
import { bindingMethod, consumerGoMod, GENERATOR_NAMES, goBindings, goMissing, goModule, goReady, goScan, methodsOf, offlineGap, productWord, provisionGoDeps, runGo, sdkVersionConst, serviceFields } from "./support.js";
import { editJson } from "../../core/mutation.js";
import { readIr } from "../../core/roles.js";
import { parseOperationKey } from "../../../src/match/key.js";
import { tail } from "../../core/proc.js";

function norm(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export const n1 = defineCriterion({
  id: "go-sdk/N1",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.stripe("go.mod", 1, "module github.com/stripe/stripe-go/v87"),
    ref.openai("go.mod", 1, "module github.com/openai/openai-go/v3"),
  ],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const missing = goMissing();
    if (missing) return ctx.unknown(missing);
    const mod = goModule(ctx.subject)!;
    const evidence: EvidenceRef[] = [];
    if (!mod.module) return ctx.fail("the Go SDK has no go.mod naming a module, so go get cannot work");
    evidence.push({ kind: "file", summary: `go.mod: module ${mod.module}${mod.goDirective ? `, go ${mod.goDirective}` : ""}` });
    const deps = await provisionGoDeps(ctx.cacheDir, mod.dir);
    if (deps.error) return ctx.unknown(deps.error, evidence);
    const scanned = await goScan(ctx.cacheDir, mod.pkgDir);
    if (!scanned.scan) return ctx.unknown(scanned.error ?? "the Go source did not scan");
    const pkg = scanned.scan.package;
    evidence.push({ kind: "text", summary: `package ${pkg}` });
    if (GENERATOR_NAMES.some((name) => norm(pkg).includes(norm(name)))) return ctx.fail(`the package is named ${pkg}, a generator's name, not the product's`, evidence);

    // An external consumer imports the client package (the module path, or its subdirectory when the
    // module keeps the client there) with no alias and builds.
    const importPath = mod.importPath ?? mod.module;
    if (importPath !== mod.module) evidence.push({ kind: "file", summary: `client package ${importPath}` });
    const consumer = join(ctx.scratch, "consumer");
    mkdirSync(consumer, { recursive: true });
    writeFileSync(join(consumer, "go.mod"), consumerGoMod("benchconsumer", mod.module, mod.dir, mod.goDirective ?? "1.22"));
    writeFileSync(join(consumer, "main.go"), `package main\n\nimport ${JSON.stringify(importPath)}\n\nfunc main() {\n\t_ = ${pkg}.${mod.constructorName}\n}\n`);
    const build = await runGo(["build", "-o", join(ctx.scratch, "consumer-bin"), "."], consumer, { cacheDir: ctx.cacheDir });
    evidence.push({ kind: "exit", summary: `consumer go build exit ${build.exit}${build.exit === 0 ? "" : `: ${tail(build.stderr, 3).replace(/\n/g, "; ")}`}` });
    const gap = build.exit !== 0 ? offlineGap(build.stderr) : undefined;
    if (gap) return ctx.unknown(`the consumer build could not be judged: ${gap}`, evidence);
    if (build.exit !== 0) return ctx.fail(`a consumer that imports ${importPath} without an alias does not build`, evidence);

    const problems: string[] = [];
    const leaf = mod.module.split("/").filter((part) => !/^v\d+$/.test(part)).pop() ?? "";
    const product = productWord(ctx.subject);
    const named = product ? norm(pkg) === norm(product) || norm(product).startsWith(norm(pkg)) : norm(leaf).replace(/^go|go$/g, "") === norm(pkg);
    if (!named) problems.push(`the package ${pkg} is not named after the product (${product ?? leaf})`);
    const version = sdkVersionConst(scanned.scan);
    const major = version ? Number(/^"v?(\d+)/.exec(version.value)![1]) : undefined;
    if (version) evidence.push({ kind: "text", summary: `${version.name} = ${version.value}` });
    if (major !== undefined && major >= 2 && !mod.module.endsWith(`/v${major}`)) problems.push(`version ${version!.value} needs the module path to end in /v${major}`);
    if (major !== undefined && major < 2 && /\/v\d+$/.test(mod.module)) problems.push(`the module path has a /vN suffix but the version is ${version!.value}`);
    if (problems.length) return ctx.partial(problems.join("; "), evidence);
    return ctx.pass(`module ${mod.module}, package ${pkg}; a consumer imports it with no alias and builds`, evidence);
  },
  redFixtures: [
    {
      id: "generator-package-name",
      describe: "the Go package is named after the generator instead of the product",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/*.go"], /^package harbor$/m, "package lockstep", "rename the package to lockstep"));
      },
    },
    {
      id: "no-module",
      describe: "go.mod names no module",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/go.mod", /^module .*$/m, "", "drop the module line"));
      },
    },
  ],
});

/** Initialisms Go writes all caps; a mixed-case one in an exported identifier reads as generated. */
const INITIALISMS = ["Id", "Url", "Uri", "Http", "Https", "Json", "Api", "Html", "Sql", "Uuid", "Ip", "Tls", "Ttl", "Xml"];
const MIXED = new RegExp(`(?:^|[a-z0-9])(${INITIALISMS.join("|")})(?=[A-Z0-9]|$)`);

export const n2 = defineCriterion({
  id: "go-sdk/N2",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("error.go", 393, "ChargeID string; HTTPStatusCode and RequestID at 432-434")],
  applies(ctx) {
    return goModule(ctx.subject) ? true : { na: "the subject has no Go SDK" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const names: string[] = [];
    for (const decl of ready.scan.decls) {
      if (!decl.exported) continue;
      names.push(decl.name);
      for (const field of decl.fields ?? []) if (field.exported && !field.embedded) names.push(field.name);
    }
    const mixed = [...new Set(names.filter((name) => MIXED.test(name)))];
    const pkg = ready.scan.package.toLowerCase();
    const stutter = ready.scan.decls.filter((decl) => decl.exported && decl.kind === "type" && decl.name.toLowerCase().startsWith(pkg) && decl.name.length > pkg.length && /^[A-Z]/.test(decl.name.slice(pkg.length)) && /Client$/.test(decl.name));
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${names.length} exported identifiers; mixed-case initialisms: ${mixed.slice(0, 6).join(", ") || "none"}; stutter: ${stutter.map((decl) => `${pkg}.${decl.name}`).join(", ") || "none"}` }];
    if (mixed.length >= 3 || mixed.length > names.length * 0.05) return ctx.fail(`${mixed.length} exported identifiers spell initialisms in mixed case: ${mixed.slice(0, 4).join(", ")}`, evidence);
    if (mixed.length || stutter.length) return ctx.partial([mixed.length ? `mixed-case initialisms: ${mixed.slice(0, 4).join(", ")}` : "", stutter.length ? `stutter: ${pkg}.${stutter[0]!.name}` : ""].filter(Boolean).join("; "), evidence);
    return ctx.pass(`${names.length} exported identifiers follow Go naming (initialisms in caps, no stutter)`, evidence);
  },
  redFixtures: [
    {
      id: "mixed-case-ids",
      describe: "ID fields and URL names are spelled Id and Url",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["go/models_*.go"], /\b(\w*)ID(\s)/g, "$1Id$2", "spell ID as Id"));
      },
    },
  ],
});

export const n3 = defineCriterion({
  id: "go-sdk/N3",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("stripe_client.go", 81, "V1Customers *v1CustomerService"), ref.stripe("customer_service.go", 23, "func (c v1CustomerService) Create(ctx, params)")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    const services = serviceFields(ready.scan, ready.clientType);
    const rootMethods = methodsOf(ready.scan, ready.clientType).map((decl) => decl.name);
    const bindings = goBindings(ctx.subject);
    const onService = bindings.filter(({ binding }) => services.some((service) => service.field === binding.service) && bindingMethod(ready.scan, ready.clientType, binding)).length;
    // "Small" is relative to the SDK's whole surface: the methods its services carry, not the
    // operations a manifest happens to bind (an exemplar binds a handful of a thousand).
    const serviceMethods = new Set(services.map((service) => service.type)).size ? [...new Set(services.map((service) => service.type))].reduce((sum, type) => sum + methodsOf(ready.scan, type).length, 0) : 0;
    const scale = Math.max(bindings.length, serviceMethods);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${services.length} service fields on ${ready.clientType} (${services.slice(0, 6).map((service) => service.field).join(", ")}) carrying ${serviceMethods} methods; ${rootMethods.length} methods on ${ready.clientType} itself; ${onService} of ${bindings.length} bound operations reached through a service` }];
    if (services.length === 0 || rootMethods.length > Math.max(10, scale / 2)) return ctx.fail(`operations are not grouped by resource: ${services.length} service fields, ${rootMethods.length} methods flat on ${ready.clientType}`, evidence);
    if (onService < bindings.length) return ctx.partial(`${bindings.length - onService} operations are not reached through a service field`, evidence);
    return ctx.pass(`${bindings.length} operations grouped under ${services.length} service fields; ${ready.clientType} keeps ${rootMethods.length} methods of its own`, evidence);
  },
  redFixtures: [
    {
      id: "flat-client",
      describe: "the root client carries every operation as its own method",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const flat = Array.from({ length: 30 }, (_, index) => `// Op${index} is flat.\nfunc (c *Client) Op${index}() error { return nil }\n`).join("\n");
        return fx.mutate(base, writeFile("go/zz_flat.go", `// Code generated by bench. DO NOT EDIT.\n\npackage harbor\n\n${flat}`, "thirty flat methods on Client"));
      },
    },
  ],
});

const VERBS: Record<string, RegExp> = {
  list: /^(List|All|Search|Iter)/,
  get: /^(Get|Retrieve|Fetch|Read|Show)/,
  create: /^(New|Create|Add|Post)/,
  update: /^(Update|Patch|Set|Modify|Edit|Replace)/,
  delete: /^(Delete|Remove|Destroy|Cancel)/,
};

export const n4 = defineCriterion({
  id: "go-sdk/N4",
  area: "go-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azure("sdk/azcore/doc.go", undefined, "introduction.md:141-152 CRUD verb table; :154 one method per REST endpoint"), ref.anthropic("model.go", 51, "Get and List")],
  applies(ctx) {
    if (!goModule(ctx.subject)) return { na: "the subject has no Go SDK" };
    return goBindings(ctx.subject).length ? true : { na: "the manifest binds no Go operation" };
  },
  async run(ctx) {
    const ready = await goReady(ctx);
    if ("unknown" in ready) return ctx.unknown(ready.unknown);
    // The operation's kind: the subject's model when it ships one, else the kind its bindings declare
    // (an exemplar's bindings.json). Either way the verb table is the row's, not the subject's.
    const ops = readIr(ctx.subject.root)?.resources.flatMap((resource) => resource.operations) ?? [];
    const declared = new Map((ctx.subject.manifest?.operations ?? []).map((row) => [row.key, (row as { kind?: string }).kind]));
    const seen = new Map<string, string>();
    const shared: string[] = [];
    const offVerb: string[] = [];
    let checked = 0;
    for (const { key, binding } of goBindings(ctx.subject)) {
      const symbol = `${binding.service}.${binding.method}`;
      if (seen.has(symbol)) shared.push(`${symbol} serves ${seen.get(symbol)} and ${key}`);
      seen.set(symbol, key);
      const parsed = parseOperationKey(key.split("#")[0]!);
      const modelOp = ops.find((candidate) => candidate.method.toUpperCase() === parsed?.method && candidate.path === parsed?.path);
      const op = modelOp ?? (parsed && declared.get(key) ? { method: parsed.method.toLowerCase(), path: parsed.path, kind: declared.get(key)! } : undefined);
      // A POST to /things/{id}/stop is a custom action, not a create; the verb table covers CRUD only.
      const action = op?.method === "post" && /\{[^}]+\}\/[^{}/]+$/.test(op.path);
      const kind = op?.method === "delete" ? "delete" : action ? undefined : op?.kind;
      const rule = kind ? VERBS[kind] : undefined;
      if (!rule) continue;
      checked += 1;
      if (!rule.test(binding.method)) offVerb.push(`${symbol} (${kind} ${key})`);
    }
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `${seen.size} methods for ${goBindings(ctx.subject).length} operations; ${offVerb.length} of ${checked} CRUD operations off the verb table${offVerb.length ? `: ${offVerb.slice(0, 3).join(", ")}` : ""}` }];
    if (checked === 0 && !shared.length) return ctx.unknown("no bound operation has a kind to check its verb against (no model and no declared kinds)", evidence);
    if (shared.length) return ctx.fail(`one method serves two endpoints: ${shared[0]}`, evidence);
    if (offVerb.length > Math.max(1, checked * 0.1)) return ctx.fail(`${offVerb.length} of ${checked} CRUD operations do not use the verb for their kind: ${offVerb.slice(0, 3).join(", ")}`, evidence);
    if (offVerb.length) return ctx.partial(`${offVerb.length} CRUD operations do not use the verb for their kind: ${offVerb.join(", ")}`, evidence);
    return ctx.pass(`one method per operation, and all ${checked} CRUD operations use List, Get, Create, Update or Delete`, evidence);
  },
  redFixtures: [
    {
      id: "verbless-lists",
      describe: "list operations are named GetViaGet and GetAll instead of List",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const rename = (value: unknown) => {
          const manifest = value as { operations: Array<{ key: string; go?: { method: string } }> };
          for (const row of manifest.operations) {
            if (row.key === "GET /v1/orders" && row.go) row.go.method = "GetViaGet";
            if (row.key === "GET /v1/customers" && row.go) row.go.method = "GetAll";
          }
          return manifest;
        };
        return fx.mutate(
          base,
          replaceInFile("go/orders.go", ") List(ctx context.Context", ") GetViaGet(ctx context.Context", "rename Orders.List"),
          replaceInFile("go/customers.go", ") List(ctx context.Context", ") GetAll(ctx context.Context", "rename Customers.List"),
          editJson("surface-manifest.v2.json", rename, "point the bindings at the new names"),
        );
      },
    },
  ],
});

export const criteria = [n1, n2, n3, n4];
