/**
 * llms.txt (llmstxt.org), rendered and validated in one place so the docs renderer and the gate read the same
 * rules (moved from src/llms-txt.ts by design-pr7 7.2; behavior unchanged).
 *
 * llms.txt order: an H1 (required), a blockquote summary, any non-heading detail,
 * then H2 sections whose bodies are lists of `[name](url)` items with optional
 * `: notes`. A section named `Optional` holds links an agent may skip.
 */

export interface LlmsLink {
  readonly title: string;
  readonly url: string;
  readonly notes?: string;
}

export interface LlmsSection {
  readonly name: string;
  readonly links: readonly LlmsLink[];
}

export interface LlmsDoc {
  readonly title: string;
  readonly summary?: string;
  readonly details: readonly string[];
  readonly sections: readonly LlmsSection[];
}

const LINK_ITEM = /^- \[([^\]]+)\]\(([^)\s]+)\)(?::\s*(.+))?$/;

/** Whitespace runs as one space, trimmed. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function renderLlmsTxt(doc: LlmsDoc): string {
  const lines = [`# ${oneLine(doc.title)}`, ""];
  if (doc.summary) lines.push(`> ${oneLine(doc.summary)}`, "");
  for (const detail of doc.details) lines.push(detail.trim(), "");
  for (const section of doc.sections) {
    if (!section.links.length) continue;
    lines.push(`## ${oneLine(section.name)}`, "");
    for (const link of section.links) {
      lines.push(`- [${oneLine(link.title).replace(/[[\]]/g, "")}](${link.url})${link.notes ? `: ${oneLine(link.notes)}` : ""}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export interface LlmsParse {
  readonly doc?: LlmsDoc;
  readonly errors: readonly string[];
}

/** Parse and validate against the convention. `errors` is empty when the file conforms. */
export function parseLlmsTxt(text: string): LlmsParse {
  const errors: string[] = [];
  const lines = text.replace(/^﻿/, "").split("\n");
  let index = 0;
  const skipBlank = () => {
    while (index < lines.length && !lines[index]!.trim()) index += 1;
  };
  skipBlank();
  const h1 = lines[index] ?? "";
  if (!/^# \S/.test(h1)) {
    errors.push("line 1: the file must start with an H1 naming the project");
    return { errors };
  }
  const title = h1.slice(2).trim();
  index += 1;
  skipBlank();
  let summary: string | undefined;
  if ((lines[index] ?? "").startsWith("> ")) {
    const quoted: string[] = [];
    while (index < lines.length && lines[index]!.startsWith(">")) {
      quoted.push(lines[index]!.replace(/^>\s?/, ""));
      index += 1;
    }
    summary = oneLine(quoted.join(" "));
  }
  const details: string[] = [];
  const sections: LlmsSection[] = [];
  let current: { name: string; links: LlmsLink[] } | undefined;
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line.trim()) continue;
    if (/^#{1}\s/.test(line)) {
      errors.push(`line ${index + 1}: only one H1 is allowed`);
      continue;
    }
    if (/^##\s/.test(line)) {
      current = { name: line.slice(3).trim(), links: [] };
      sections.push(current);
      continue;
    }
    if (/^#{3,}\s/.test(line)) {
      errors.push(`line ${index + 1}: headings below H2 are not part of the format`);
      continue;
    }
    if (!current) {
      details.push(line);
      continue;
    }
    const match = LINK_ITEM.exec(line);
    if (!match) {
      errors.push(`line ${index + 1}: an H2 section holds only "- [name](url): notes" items`);
      continue;
    }
    current.links.push({ title: match[1]!, url: match[2]!, ...(match[3] ? { notes: match[3] } : {}) });
  }
  for (const section of sections) {
    if (!section.links.length) errors.push(`section "${section.name}" has no links`);
  }
  if (!summary) errors.push("no blockquote summary under the H1");
  return { doc: { title, ...(summary ? { summary } : {}), details, sections }, errors };
}

/* ------------------------------------------------------------------------
 * llms.txt and llms-full.txt of a kit (design-pr7 5.11): the links, and the full text of the README and the
 * reference pages, whose fences are the same includes.
 * --------------------------------------------------------------------- */

export function kitLlmsTxt(meta: { product: string; summary: string; pages: ReadonlyArray<{ slug: string; title: string; count: number }>; migration?: boolean }): string {
  return renderLlmsTxt({
    title: meta.product,
    summary: meta.summary,
    details: ["Every code block in these files is a tested example from `examples/`; `examples/catalog.yaml` lists them."],
    sections: [
      {
        name: "Docs",
        links: [
          { title: "README", url: "README.md", notes: "install, quickstart, authentication, usage" },
          { title: "CLI", url: "CLI.md", notes: "commands, flags, exit codes, environment" },
          { title: "MCP server", url: "MCP.md", notes: "client configuration, tools, approval rules" },
          { title: "AGENTS", url: "AGENTS.md", notes: "for coding agents working in this folder" },
          { title: "API reference index", url: "api.md" },
        ],
      },
      { name: "Reference", links: meta.pages.map((page) => ({ title: page.title, url: `reference/${page.slug}.md`, notes: `${page.count} operation${page.count === 1 ? "" : "s"}` })) },
      {
        name: "Optional",
        links: [
          // Links point at Markdown or text only (llmstxt.org); the catalog is named in the details line above.
          { title: "Full text", url: "llms-full.txt", notes: "the README and every reference page in one file" },
          { title: "Changelog", url: "CHANGELOG.md", notes: "what changed in each release" },
          ...(meta.migration ? [{ title: "Migration guide", url: "MIGRATION.md", notes: "before and after code for the breaking changes" }] : []),
        ],
      },
    ],
  });
}

/** llms-full.txt: the README, then every reference page, each under a comment naming its file. */
export function kitLlmsFull(parts: ReadonlyArray<{ path: string; text: string }>): string {
  return `${parts.map((part) => `<!-- file: ${part.path} -->\n\n${part.text.trimEnd()}`).join("\n\n")}\n`;
}
