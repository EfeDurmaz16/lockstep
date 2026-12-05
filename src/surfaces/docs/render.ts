/**
 * The contract renderer of the docs surface (design-pr7 4.10 and 5.11): the example programs and every document,
 * from the model, the kit table, the example set and the recordings. Before it hands a file over it runs the fence
 * lint on every document it wrote; a problem throws FenceLintError, so generateKit stops before anything is
 * written. Its account for bind is the reference section it wrote for each operation.
 *
 * Files the docs group keeps from their own writers (CHANGELOG.md and MIGRATION.md from src/kit-changelog.ts, the
 * SDK packs' sections of api.md, the quickstart programs and the package smoke tests) are joined by the docs group
 * in src/legacy-emit/kit.ts, not written here.
 */
import type { EmittedSymbol, EmittedSymbols } from "../../client/bind.js";
import { codeSamplesOverlay, OVERLAY_FILE } from "../../examples/overlay.js";
import type { KitFile } from "../../kit/generate.js";
import { LAYOUT } from "../layout.js";
import { installPlan } from "../mcp/install.js";
import type { SurfaceContext, SurfaceRenderer } from "../registry.js";
import { agentsText, maintainingText } from "./agents.js";
import { FenceLintError, identityEnvNames, lintFences } from "./lint.js";
import { kitLlmsFull, kitLlmsTxt } from "./llms.js";
import { docsInput } from "./pages.js";
import { readmeText } from "./readme.js";
import { apiMdText, referencePage } from "./reference.js";
import { skillFiles } from "./skills.js";

function kitFile(path: string, text: string): KitFile {
  return { path, text: () => text };
}

/**
 * Every docs file of one generation, linted, and the docs symbols the reference pages wrote. Beyond the model and
 * the table it reads the generation's example set (SurfaceContext.examples, built in src/legacy-emit/kit.ts from
 * src/examples) and the spec's own description, which the README quotes under Overview.
 */
export function renderDocs(ctx: SurfaceContext): { files: KitFile[]; written: EmittedSymbol[] } {
  const { model, table, examples } = ctx;
  const install = installPlan(model.identity, ctx.inputs.options.registries);
  const input = docsInput(model, table, examples, install, ctx.description);
  const docs = new Map<string, string>();
  const written: EmittedSymbol[] = [];
  const readme = readmeText(input);
  docs.set(LAYOUT.docs.readme, readme);
  const references: Array<{ path: string; text: string }> = [];
  for (const page of input.pages) {
    const rendered = referencePage(input, page);
    const path = `${LAYOUT.docs.reference}/${page.slug}.md`;
    references.push({ path, text: rendered.text });
    docs.set(path, rendered.text);
    written.push(...rendered.written);
  }
  docs.set(LAYOUT.docs.agents, agentsText(input));
  docs.set(LAYOUT.docs.maintaining, maintainingText(input));
  docs.set(LAYOUT.docs.api, apiMdText(input));
  for (const skill of skillFiles(input)) docs.set(skill.path, skill.text);
  const summary = readme.split("\n").find((line, index) => index > 0 && line.trim() && !line.startsWith("#")) ?? model.identity.product;
  docs.set(LAYOUT.docs.llms, kitLlmsTxt({ product: model.identity.product, summary, pages: input.pages.map((page) => ({ slug: page.slug, title: page.title, count: page.operations.length })) }));
  docs.set(LAYOUT.docs.llmsFull, kitLlmsFull([{ path: LAYOUT.docs.readme, text: readme }, ...references]));

  const problems = lintFences(docs, { examples, install, identity: table.identity, envNames: identityEnvNames(table.identity, table.context) });
  if (problems.length) throw new FenceLintError(problems);

  const files = [
    ...examples.files().map((file) => kitFile(file.path, file.text)),
    kitFile(OVERLAY_FILE, codeSamplesOverlay(examples.catalog, model)),
    ...[...docs].map(([path, text]) => kitFile(path, text)),
  ];
  return { files, written };
}

export function contractRenderer(): SurfaceRenderer {
  let written: EmittedSymbol[] | undefined;
  return {
    files(ctx) {
      const rendered = renderDocs(ctx);
      written = rendered.written;
      return rendered.files;
    },
    emitted(ctx): EmittedSymbols {
      if (!written) written = renderDocs(ctx).written;
      return { target: "docs", operations: written };
    },
  };
}
