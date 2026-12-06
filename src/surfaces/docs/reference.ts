/**
 * reference/<page>.md and the route tables of api.md (design-pr7 5.11). Per operation: its route, its summary and
 * description, its parameters from the kit table, its return type, the paging sentence, one tested example per
 * language that has one, and the recorded output. The paging sentence names OperationContract.page.symbols, one
 * target at a time, so it can only name a pager the model planned and bind proved.
 */
import type { OperationContract } from "../../client/model.js";
import type { EmittedSymbol } from "../../client/bind.js";
import { EXAMPLE_LANGS } from "../../examples/catalog.js";
import type { OperationRow } from "../../kit-runtime/core/row.js";
import { exampleFence, outputFence, quotedProse } from "./include.js";
import { cell, contractOf, minimalId, referenceLink, typeText, type DocsInput, type DocsPage } from "./pages.js";

/** One sentence per target that plans a pager: the call that walks every page. */
export function pagingSentences(contract: OperationContract, bin: string): string[] {
  const symbols = contract.page?.symbols;
  if (!symbols) return [];
  return [
    symbols.ts ? `In TypeScript, \`client.${symbols.ts.path.join(".")}()\` walks every page.` : undefined,
    symbols.python ? `In Python, \`client.${symbols.python.path.join(".")}()\` walks every page.` : undefined,
    symbols.go ? `In Go, \`client.${symbols.go.path.join(".")}()\` walks every page.` : undefined,
    symbols.cli ? `On the command line, \`${[bin, ...symbols.cli.path].join(" ")}\` fetches every page.` : undefined,
  ].filter((line): line is string => line !== undefined);
}

function parameters(input: DocsInput, row: OperationRow): string[] {
  const shown = row.inputs.filter((field) => !(field.in === "body" && !field.bodyPath?.length && row.body?.mode === "fields"));
  if (!shown.length) return [];
  return [
    "| Name | In | Type | Required | Description |",
    "| --- | --- | --- | --- | --- |",
    ...shown.map((field) => `| \`${cell(field.wire)}\` | ${field.in} | ${cell(typeText(field.type, input.types))} | ${field.required ? "yes" : "no"} | ${cell(field.deprecated ? `Deprecated. ${field.doc ?? ""}` : field.doc)} |`),
    "",
  ];
}

function returns(input: DocsInput, row: OperationRow): string {
  const status = row.response.status !== undefined ? ` (${row.response.status})` : "";
  switch (row.response.kind) {
    case "empty": return `Returns nothing${status}.`;
    case "bytes": return `Returns the response bytes${row.response.media ? ` (\`${row.response.media}\`)` : ""}${status}.`;
    case "text": return `Returns text${status}.`;
    case "sse": return `Returns a stream of ${row.response.event ? `\`${typeText(row.response.event, input.types)}\`` : ""} events${status}.`.replace("of  events", "of events");
    default: return `Returns \`${typeText(row.response.type, input.types)}\`${status}.`;
  }
}

function section(input: DocsInput, row: OperationRow): string[] {
  const contract = contractOf(input, row);
  const id = minimalId(contract);
  const examples = EXAMPLE_LANGS.flatMap((lang) => {
    const fence = exampleFence(input.examples, id, lang);
    return fence ? [fence, ""] : [];
  });
  const output = outputFence(input.examples, id);
  const paging = pagingSentences(contract, input.model.identity.bins.cli);
  return [
    `<a id="${row.docs.anchor}"></a>`,
    "",
    `## ${contract.names.docs!.path.join(".")}`,
    "",
    `\`${row.method.toUpperCase()} ${row.path}\``,
    "",
    ...(contract.deprecation ? [`Deprecated.${contract.deprecation.message ? ` ${quotedProse(contract.deprecation.message)}` : ""}`, ""] : []),
    ...(contract.prose.summary ? [quotedProse(contract.prose.summary), ""] : []),
    ...(contract.prose.description && contract.prose.description !== contract.prose.summary ? [quotedProse(contract.prose.description), ""] : []),
    ...parameters(input, row),
    returns(input, row),
    "",
    ...(paging.length ? [paging.join(" "), ""] : []),
    ...examples,
    ...(output ? ["Output:", "", output, ""] : []),
  ];
}

/** One reference page, and the docs symbols it wrote (one per operation section). */
export function referencePage(input: DocsInput, page: DocsPage): { text: string; written: EmittedSymbol[] } {
  const written: EmittedSymbol[] = [];
  const lines = [
    `# ${page.title}`,
    "",
    `The ${page.title} operations of the ${input.model.identity.product} API. Each example is a tested program in \`examples/\`; [the README](../README.md) shows how to build a client.`,
    "",
  ];
  for (const row of page.operations) {
    lines.push(...section(input, row));
    const contract = contractOf(input, row);
    written.push({ key: contract.key, path: [...contract.names.docs!.path] });
  }
  return { text: `${lines.join("\n").trimEnd()}\n`, written };
}

/** The route tables of api.md; the SDK packs' sections follow them. */
export function apiMdText(input: DocsInput): string {
  const lines = [`# ${input.model.identity.product} API reference`, "", `${input.model.operations.size} operations, by docs page. The sections after the tables list every method of each SDK.`, ""];
  for (const page of input.pages) {
    lines.push(`## ${page.title}`, "", "| Call | HTTP | Summary |", "| --- | --- | --- |");
    for (const row of page.operations) {
      const contract = contractOf(input, row);
      lines.push(`| [\`${contract.names.docs!.path.join(".")}\`](${referenceLink(input, row, "root")}) | \`${row.method.toUpperCase()} ${cell(row.path)}\` | ${cell(contract.prose.summary)} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}
