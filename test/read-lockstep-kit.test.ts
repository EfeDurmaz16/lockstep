// A Lockstep kit read through its own answer key (design-pr6 4.11, stage X.2). PR 4's DialectPack is not in this
// tree, so this test plays the pack's fixture: the Harbor kit, generated from the committed examples/harbor spec
// and written to disk, is read with PR 2's manifest readers over a real folder. Every operation of the spec must
// be found in each SDK's api.md section (recall 1.0), and .lockstep.stats.yml must state the operation count.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { generateKit, writeKit } from "../src/kit/generate.js";
import { inputsOf } from "../src/kit/inputs.js";
import { localRepoView } from "../src/org/repo-view.js";
import { apimdReader } from "../src/read/manifests/apimd.js";
import { statsReader } from "../src/read/manifests/stats.js";

const ROOT = resolve(import.meta.dirname, "..");
const SPEC = join(ROOT, "examples/harbor/openapi.yaml");
const out = mkdtempSync(join(tmpdir(), "lockstep-read-kit-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

function harborKit() {
  const text = readFileSync(SPEC, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: SPEC, specText: text });
  const view = legacyApi(SPEC, { text });
  const graph = graphOfView(view);
  writeKit(generateKit(graph, inputs, { view }), out);
  const routes = [...graph.operations.values()].map((node) => `${node.route.method.toUpperCase()} ${node.route.path}`);
  return { routes, view: localRepoView(out) };
}

describe("a Lockstep kit read by its answer key", () => {
  const { routes, view } = harborKit();

  it("finds every operation in each SDK section of api.md", async () => {
    const entries = await view.list();
    expect(apimdReader.applies({} as never, entries)).toContain("api.md");
    const manifest = await apimdReader.read(view, "api.md");
    expect(manifest?.operations?.length).toBeGreaterThan(0);
    const text = readFileSync(join(out, "api.md"), "utf8").split("\n");
    const heading = (name: string) => text.indexOf(`## ${name}`) + 1;
    const sections = [
      { name: "TypeScript", from: heading("TypeScript"), to: heading("Python") },
      { name: "Python", from: heading("Python"), to: heading("Go") },
      { name: "Go", from: heading("Go"), to: text.length + 1 },
    ];
    for (const section of sections) expect(section.from, section.name).toBeGreaterThan(0);
    expect(routes.length).toBe(12);
    for (const section of sections) {
      const found = new Set(
        (manifest?.operations ?? [])
          .filter((operation) => operation.line! > section.from && operation.line! < section.to)
          .map((operation) => `${operation.verb} ${operation.path}`),
      );
      const missing = routes.filter((route) => !found.has(route));
      expect(missing, `${section.name}: recall ${(routes.length - missing.length) / routes.length}`).toEqual([]);
    }
  });

  it("states the operation count in .lockstep.stats.yml configured_endpoints", async () => {
    const manifest = await statsReader.read(view, ".lockstep.stats.yml");
    expect(manifest?.endpointCount).toBe(routes.length);
  });
});
