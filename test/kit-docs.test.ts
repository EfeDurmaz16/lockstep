import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import type { ApiIR } from "../src/ir.js";
import { buildDocCall, docCallViolations } from "../src/doc-calls.js";
import {
  findPlaceholders,
  validateExample,
} from "../src/example-synth.js";
import { viewExampleHints } from "../src/graph/legacy.js";
import { parseLlmsTxt, validateSkill } from "../src/llms-txt.js";
import { mergeChangelog, nextVersion, semverBump } from "../src/kit-changelog.js";
import { diffIr } from "../src/impact.js";
import { shellWords } from "../src/subjects/docs.js";
import { tsDocExamples } from "./helpers/ts-doc-examples.js";
import { readCliSpec } from "../src/cli-kit/emit.js";

const harborText = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const harbor = parseOpenApi("harbor", harborText);

/** Every spec fixture the parser accepts: the real-world slices the audits used, trimmed. */
function fixtureApis(): Array<{ name: string; api: ApiIR; text: string }> {
  const dir = resolve("test/fixtures");
  const out: Array<{ name: string; api: ApiIR; text: string }> = [{ name: "harbor", api: harbor, text: harborText }];
  for (const name of readdirSync(dir).filter((file) => /\.(ya?ml|json)$/.test(file)).sort()) {
    const text = readFileSync(resolve(dir, name), "utf8");
    try {
      const api = parseOpenApi(name, text);
      if (api.resources.length) out.push({ name, api, text });
    } catch {
      // Fixtures that exist to prove a parse refusal are not docs inputs.
    }
  }
  return out;
}

const SHIPPED_DOCS = (files: Record<string, string>) =>
  Object.entries(files).filter(([path]) =>
    path === "README.md" || path === "AGENTS.md" || path === "api.md" || path === "llms.txt" || path === "llms-full.txt" ||
    path === "CHANGELOG.md" || path === "MIGRATION.md" || path.startsWith("reference/") || path.startsWith("skills/"),
  );

describe("generated docs examples", () => {
  const fixtures = fixtureApis();

  it("validates every documented request against the spec, on every fixture", () => {
    let checked = 0;
    for (const { name, api, text } of fixtures) {
      const hints = viewExampleHints(api, text);
      const plan = buildSurfacePlan(api, true);
      for (const resource of api.resources) {
        for (const op of resource.operations) {
          const row = plan.operations.find((item) => item.operationId === op.id && item.method === op.method.toUpperCase() && item.path === op.path)!;
          const call = buildDocCall(api, resource, op, { ts: row.semantic.ts, py: row.semantic.py, cli: row.cli }, { hints });
          const where = `${name} ${op.method.toUpperCase()} ${op.path}`;
          if (op.body && op.method !== "get") {
            expect(validateExample(op.body, call.args.body, api.schemas), where).toEqual([]);
          }
          // Path params too: an enum or format path param must not get the seeded id.
          for (const param of op.pathParams) {
            const value = call.args.path.find((row) => row.name === param.name)?.value;
            expect(validateExample(param.schema, value, api.schemas), `${where} path ${param.name}`).toEqual([]);
          }
          // And the spec's own constraints the IR drops: pattern, bounds, lengths, inline enums.
          expect(docCallViolations(op, call.args, hints), where).toEqual([]);
          for (const param of [...op.queryParams, ...op.headerParams, ...op.cookieParams]) {
            if (!param.required || param.name.toLowerCase() === "idempotency-key") continue;
            const bag = op.queryParams.includes(param) ? call.args.query : op.headerParams.includes(param) ? call.args.headers : call.args.cookies;
            expect(bag[param.name], `${where} ${param.name}`).toBeDefined();
            expect(validateExample(param.schema, bag[param.name], api.schemas), `${where} ${param.name}`).toEqual([]);
          }
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  }, 120_000);

  it("ships no placeholder example and no generator env var in any doc or doc comment", () => {
    for (const { name, api, text } of fixtures) {
      const files = generateSurfaces(api, { sanitizeIds: true, specText: text }).files;
      for (const [path, body] of [...SHIPPED_DOCS(files), ["sdk.ts", files["sdk.ts"] ?? ""] as [string, string]]) {
        // Whole @example blocks, not only their first line: a multi-line call hides its body below it.
        const fences = path === "sdk.ts"
          ? tsDocExamples(body).join("\n")
          : [...body.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((row) => row[1] ?? "").join("\n");
        expect(findPlaceholders(fences), `${name} ${path}`).toEqual([]);
        if (path !== "sdk.ts") expect(body, `${name} ${path}`).not.toContain("LOCKSTEP_");
      }
      // API users read these; only spec prose may name the generator (Harbor's own description does).
      const prose = text.match(/lockstep/gi)?.length ?? 0;
      for (const path of ["README.md", "llms.txt", "llms-full.txt"]) {
        expect((files[path] ?? "").match(/lockstep/gi)?.length ?? 0, `${name} ${path}`).toBeLessThanOrEqual(path === "llms.txt" ? 0 : prose);
      }
    }
  }, 180_000);

  it("leads the README with install, auth and the write call, then pagination, errors and retries", () => {
    const readme = generateSurfaces(harbor).files["README.md"] ?? "";
    const order = ["## Installation", "### Requirements", "## Authentication", "## Usage", "client.orders.create(", "## Pagination", "## Errors", "### Request IDs", "## Retries and timeouts", "## Command line", "## Reference", "## Versioning"];
    const positions = order.map((needle) => readme.indexOf(needle));
    expect(positions.every((position) => position >= 0), JSON.stringify(positions)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(readme).toContain("npm install /path/to/harbor-kit");
    expect(readme).toContain('export HARBOR_API_KEY="your-api-key"');
    expect(readme).not.toMatch(/lockstep (generate|check|publish)/);
  });

  it("gives CLI help examples a seeded id and a valid body, not placeholders", () => {
    const cli = generateSurfaces(harbor).files["cli.ts"] ?? "";
    // The #93 command table writes the help examples: path ids positional, seeded.
    const spec = readCliSpec(cli);
    expect(spec?.commands.find((command) => command.key === "orders get")?.examples).toContain("orders get order_1");
    expect(spec?.commands.find((command) => command.key === "orders create")?.examples.some((example) => example.startsWith("orders create --"))).toBe(true);
    expect(cli).not.toMatch(/ ID --json/);
  });

  it("teaches the key for an API that declares security per operation only (Vercel shape)", () => {
    const spec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Vercel API", version: "1" },
      servers: [{ url: "https://api.example.test" }],
      // Vercel: an empty global security array, two schemes, each operation names one.
      security: [],
      components: {
        securitySchemes: {
          bearerToken: { type: "http", scheme: "bearer" },
          oauth2: { type: "oauth2", flows: { authorizationCode: { authorizationUrl: "https://api.example.test/oauth/authorize", tokenUrl: "https://api.example.test/oauth/token", scopes: {} } } },
        },
      },
      paths: {
        "/v1/projects": {
          get: { operationId: "listProjects", security: [{ bearerToken: [] }], responses: { 200: { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } } } } } } },
        },
      },
    });
    const files = generateSurfaces(parseOpenApi("vercel-slice", spec)).files;
    const readme = files["README.md"] ?? "";
    expect(readme).not.toContain("does not declare authentication");
    expect(readme).toContain('export VERCEL_API_KEY="your-api-key"');
    // The native clients take the key as `apiKey` and `api_key` (design-pr6 4.12); `token:` was the legacy option.
    expect(readme).toContain("apiKey: process.env.VERCEL_API_KEY");
    expect(readme).toContain('api_key=os.environ.get("VERCEL_API_KEY")');
    expect(readme).not.toContain("Vercel API API");
  });

  it("writes a per-resource reference with params, returns and an example in each language", () => {
    const files = generateSurfaces(harbor).files;
    const orders = files["reference/orders.md"] ?? "";
    expect(orders).toContain("## create");
    expect(orders).toContain("`POST /v1/orders`");
    expect(orders).toContain("| `customer_id` | body | string | yes |");
    expect(orders).toContain("Returns `Order` (201).");
    expect(orders).toContain('const order = await client.orders.create({ customer_id: "customer_1" });');
    expect(orders).toContain('order = client.orders.create(customer_id="customer_1")');
    // The #93 CLI takes the body as --data and reads its key from HARBOR_API_KEY itself.
    expect(orders).toContain(`harbor orders create --data '{"customer_id":"customer_1"}' --json`);
    expect(orders).toContain('curl -X POST "http://127.0.0.1:8788/v1/orders"');
    const index = files["api.md"] ?? "";
    for (const op of harbor.resources.flatMap((resource) => resource.operations)) expect(index).toContain(`\`${op.method.toUpperCase()} ${op.path}\``);
  });

  it("emits an llms.txt that follows the convention and links only to files the kit ships", () => {
    for (const { name, api, text } of fixtures.slice(0, 12)) {
      const files = generateSurfaces(api, { specText: text }).files;
      const parsed = parseLlmsTxt(files["llms.txt"] ?? "");
      expect(parsed.errors, name).toEqual([]);
      expect(parsed.doc?.sections.map((section) => section.name)).toEqual(["Docs", "Reference", "Optional"]);
      for (const link of parsed.doc?.sections.flatMap((section) => section.links) ?? []) {
        expect(files[link.url], `${name} ${link.url}`).toBeDefined();
      }
      for (const path of Object.keys(files).filter((file) => file.startsWith("reference/"))) {
        expect(files["llms-full.txt"], `${name} ${path}`).toContain(`<!-- source: ${path} -->`);
      }
    }
  }, 120_000);

  it("writes Agent Skills whose name matches the folder, per resource and in code mode", () => {
    const perResource = generateSurfaces(harbor).files;
    const many = parseOpenApi("many", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Many", version: "1" },
      paths: Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`/r${index}`, { get: { operationId: `listR${index}`, responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "string" } } } } } } } }])),
    }));
    const codeMode = generateSurfaces(many).files;
    const skills = [...Object.entries(perResource), ...Object.entries(codeMode)].filter(([path]) => path.startsWith("skills/"));
    expect(skills.map(([path]) => path)).toContain("skills/harbor-orders/SKILL.md");
    expect(skills.map(([path]) => path)).toContain("skills/many-code-mode/SKILL.md");
    for (const [path, body] of skills) expect(validateSkill(body, path.split("/")[1]!), path).toEqual([]);
  });

  it("teaches an agent this API's surfaces in AGENTS.md", () => {
    const agents = generateSurfaces(harbor).files["AGENTS.md"] ?? "";
    expect(agents).toContain("## Calling the Harbor API");
    expect(agents).toContain("`HARBOR_API_KEY`");
    expect(agents).toContain('const result = await client.orders.create({ customer_id: "customer_1" });');
    expect(agents).toContain(`harbor orders create --data '{"customer_id":"customer_1"}' --json`);
    expect(agents).toContain('{"name":"execute","arguments":{"code":"async () => client.orders.create({ customer_id: \\"customer_1\\" })"}}');
    expect(agents).toContain("- Smoke test the TypeScript package: `npm test`");
  });

});

describe("release notes from the spec diff", () => {
  const v2Text = readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8");
  const v2 = parseOpenApi("harbor-v2", v2Text);
  const files = generateSurfaces(v2, { previous: { api: harbor, specText: harborText, version: "1.4.0" }, changelogHistory: "# Changelog\n\n## [1.4.0]\n\nOlder entry.\n" }).files;

  it("groups the changelog entry and names each change in SDK terms", () => {
    const changelog = files["CHANGELOG.md"] ?? "";
    // The kit is still 0.1.0, behind the 2.0.0 these changes call for, so the entry is Unreleased.
    expect(changelog.indexOf("## [Unreleased]")).toBeLessThan(changelog.indexOf("## [1.4.0]"));
    expect(changelog).not.toContain("## [0.1.0]");
    expect(changelog).toContain("Older entry.");
    expect(changelog).toContain("### Breaking changes");
    expect(changelog).toContain("- `NewShipment.country` (used by `shipments.create`) is now required.");
    expect(changelog).toContain("- `Order.status` (used by `orders.create`) no longer allows `\"cancelled\"`.");
    expect(changelog).toContain("### Added");
    expect(changelog).toContain("- New `shipments.list` (`GET /v1/shipments`).");
    expect(changelog).toContain("these changes call for a major release, at least 2.0.0");
  });

  it("writes a migration guide with before and after code for a newly required field", () => {
    const migration = files["MIGRATION.md"] ?? "";
    expect(migration).toContain("# Migrating from 1.4.0 to the next release");
    expect(migration).toContain('await client.shipments.create({ order_id: "order_1", carrier: "UPS" });');
    expect(migration).toContain('await client.shipments.create({ order_id: "order_1", carrier: "UPS", country: "US" });');
    expect(migration).toContain('client.shipments.create(order_id="order_1", carrier="UPS", country="US")');
    expect(files["README.md"]).toContain("[`MIGRATION.md`](MIGRATION.md)");
    expect(parseLlmsTxt(files["llms.txt"] ?? "").doc?.sections.at(-1)?.links.map((link) => link.url)).toContain("MIGRATION.md");
  });

  it("maps change classes to the semver bump", () => {
    expect(semverBump(diffIr(harbor, v2))).toBe("major");
    expect(semverBump(diffIr(harbor, harbor))).toBe("patch");
    expect(nextVersion("1.4.0", "major")).toBe("2.0.0");
    expect(nextVersion("0.3.1", "major")).toBe("0.4.0");
    expect(nextVersion("1.4.0", "minor")).toBe("1.5.0");
  });

  it("keeps the history and replaces an entry for the same version", () => {
    const merged = mergeChangelog("## [2.0.0]\n\nNew.\n", "# Changelog\n\n## [2.0.0]\n\nStale.\n\n## [1.0.0]\n\nOld.\n");
    expect(merged).toBe("# Changelog\n\n## [2.0.0]\n\nNew.\n\n## [1.0.0]\n\nOld.\n");
  });

  it("keeps an existing changelog untouched when no previous spec is named", () => {
    const history = "# Changelog\n\n## [0.1.0]\n\nHand-written notes.\n";
    expect(generateSurfaces(harbor, { changelogHistory: history }).files["CHANGELOG.md"]).toBe(history);
  });
});

describe("docs-run shell words", () => {
  it("quotes like a POSIX shell and expands only the variables it is given", () => {
    expect(shellWords(`harbor orders create --body '{"a":"$X"}' --token "$KEY" --json`, { KEY: "k1", X: "no" })).toEqual([
      "harbor", "orders", "create", "--body", '{"a":"$X"}', "--token", "k1", "--json",
    ]);
    expect(shellWords(`a "b c" 'd e'`, {})).toEqual(["a", "b c", "d e"]);
    expect(() => shellWords(`a 'b`, {})).toThrow(/unterminated/);
  });
});
