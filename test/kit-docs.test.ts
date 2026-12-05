import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { legacyNames } from "../src/legacy-emit/adapter.js";
import type { ApiIR } from "../src/ir.js";
import { buildDocCall, docCallViolations } from "../src/doc-calls.js";
import {
  findPlaceholders,
  validateExample,
} from "../src/example-synth.js";
import { viewExampleHints } from "../src/graph/legacy.js";
import { parseLlmsTxt } from "../src/surfaces/docs/llms.js";
import { mergeChangelog, nextVersion, semverBump } from "../src/kit-changelog.js";
import { diffIr } from "../src/impact.js";
import { shellWords } from "../src/subjects/docs.js";
import { tsDocExamples } from "./helpers/ts-doc-examples.js";

const harborText = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const harbor = specView("harbor", harborText);

/** Every spec fixture the parser accepts: the real-world slices the audits used, trimmed. */
function fixtureApis(): Array<{ name: string; api: ApiIR; text: string }> {
  const dir = resolve("test/fixtures");
  const out: Array<{ name: string; api: ApiIR; text: string }> = [{ name: "harbor", api: harbor, text: harborText }];
  for (const name of readdirSync(dir).filter((file) => /\.(ya?ml|json)$/.test(file)).sort()) {
    const text = readFileSync(resolve(dir, name), "utf8");
    try {
      const api = specView(name, text);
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
      const plan = legacyNames(api).surface;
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
      const files = viewKit(api, { sanitizeIds: true, specText: text }).files;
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

  it("gives CLI help examples a seeded id and a valid body, not placeholders", () => {
    // The contract CLI keeps its help examples in cli-surface.json; leaf help prints them.
    const surface = JSON.parse(viewKit(harbor).files["cli-surface.json"] ?? "{}") as { commands: Array<{ path: string[]; examples?: string[] }> };
    const examplesOf = (path: string) => surface.commands.find((command) => command.path.join(" ") === path)?.examples ?? [];
    expect(examplesOf("orders get").some((example) => /^harbor orders get \S+/.test(example) && !/<[^>]+>|\bID\b/.test(example))).toBe(true);
    expect(examplesOf("orders create").some((example) => example.startsWith("harbor orders create --"))).toBe(true);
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
    const files = viewKit(specView("vercel-slice", spec)).files;
    const readme = files["README.md"] ?? "";
    expect(readme).not.toContain("does not declare authentication");
    expect(readme).toMatch(/<!-- static: env -->\n```bash\nexport VERCEL_API_KEY="your-[a-z-]+"\n```/);
    // The native clients read the key from the environment themselves (design-pr6 4.12), so Usage names the env var
    // each client reads instead of passing it; `token:` was the legacy option.
    expect(readme).toMatch(/Each reads `VERCEL_API_KEY`/);
    expect(readme).not.toContain("token:");
    expect(readme).not.toContain("Vercel API API");
  });
});

describe("release notes from the spec diff", () => {
  const v2Text = readFileSync(resolve("examples/harbor/openapi-v2.yaml"), "utf8");
  const v2 = specView("harbor-v2", v2Text);
  const files = viewKit(v2, { previous: { api: harbor, specText: harborText, version: "1.4.0" }, changelogHistory: "# Changelog\n\n## [1.4.0]\n\nOlder entry.\n" }).files;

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
    expect(files["README.md"]).toContain("[MIGRATION.md](MIGRATION.md)");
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
    expect(viewKit(harbor, { changelogHistory: history }).files["CHANGELOG.md"]).toBe(history);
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
