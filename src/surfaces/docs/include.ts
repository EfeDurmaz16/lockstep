/**
 * The fences a shipped document may hold (design-pr7 decision 9 and 5.11): an include of a tested example, or one
 * of four static kinds that each have a machine check. Every fence is written here, after its marker line:
 *
 *   <!-- example: <id> <lang> -->   the body is the example's tagged region, byte for byte
 *   <!-- static: install -->        install lines the kit's install plan prints
 *   <!-- static: mcp-config -->     JSON naming the kit's MCP bin and only its own environment names
 *   <!-- static: output <id> -->    the current recording of example <id>
 *   <!-- static: env -->            NAME= lines, each a name of the kit's identity
 *
 * The fence lint (lint.ts) reads the same markers.
 */
import type { ExampleSet } from "../../examples/render.js";
import type { ExampleId, ExampleLang } from "../../examples/types.js";

export type StaticKind = "install" | "mcp-config" | "output" | "env";
export const STATIC_KINDS: readonly StaticKind[] = Object.freeze(["install", "mcp-config", "output", "env"] as const);

/** The info string of each example language's fence. */
export const FENCE_LANG: Readonly<Record<ExampleLang, string>> = Object.freeze({
  ts: "ts", python: "python", "python-async": "python", go: "go", cli: "sh", curl: "bash", mcp: "json",
});

export function exampleMarker(id: ExampleId, lang: ExampleLang): string {
  return `<!-- example: ${id} ${lang} -->`;
}

export function staticMarker(kind: StaticKind, id?: ExampleId): string {
  return `<!-- static: ${kind}${id !== undefined ? ` ${id}` : ""} -->`;
}

/** A fence around `body` that no line of the body closes. */
function fenced(info: string, body: string): string {
  let ticks = "```";
  while (body.split("\n").some((line) => line.trimStart().startsWith(ticks))) ticks += "`";
  return `${ticks}${info}\n${body}\n${ticks}`;
}

/** The marker and the fence of one example in one language; undefined when the kit has no such example. */
export function exampleFence(examples: ExampleSet, id: ExampleId, lang: ExampleLang): string | undefined {
  const body = examples.snippet(id, lang);
  return body === undefined ? undefined : `${exampleMarker(id, lang)}\n${fenced(FENCE_LANG[lang], body)}`;
}

/** The recorded output of an example as a JSON fence; undefined when no current recording exists. */
export function outputFence(examples: ExampleSet, id: ExampleId): string | undefined {
  const recording = examples.recording(id);
  return recording === undefined ? undefined : `${staticMarker("output", id)}\n${fenced("json", JSON.stringify(recording.result, null, 2))}`;
}

export function staticFence(kind: Exclude<StaticKind, "output">, lang: string, text: string): string {
  return `${staticMarker(kind)}\n${fenced(lang, text.replace(/\n+$/, ""))}`;
}

/**
 * Prose quoted from the spec, with its fenced blocks turned into indented ones: the spec's own code is shown, but
 * it is not a fence of the kit (it is not a tested example).
 */
export function quotedProse(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let open: string | undefined;
  for (const line of lines) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (open === undefined && fence) {
      open = fence;
      out.push("");
      continue;
    }
    if (open !== undefined && fence && fence[0] === open[0] && fence.length >= open.length && line.trim() === fence) {
      open = undefined;
      out.push("");
      continue;
    }
    out.push(open !== undefined ? `    ${line}` : line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
