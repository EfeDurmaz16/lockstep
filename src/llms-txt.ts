/**
 * llms.txt (llmstxt.org) and Agent Skills frontmatter (agentskills.io), rendered and
 * validated in one place so the emitter and the gate read the same rules.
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

function oneLine(text: string): string {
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

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
}

const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A skill name from free text: lowercase, single hyphens, at most 64 characters. */
export function skillName(raw: string): string {
  const slug = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  const cut = (slug || "skill").slice(0, 64).replace(/-+$/g, "");
  return cut || "skill";
}

export function renderSkillFrontmatter(meta: SkillFrontmatter): string {
  const description = oneLine(meta.description).slice(0, 1024);
  return `---\nname: ${meta.name}\ndescription: ${JSON.stringify(description)}\n---\n`;
}

/** Validate a SKILL.md against the Agent Skills spec. `dir` is the skill's folder name. */
export function validateSkill(text: string, dir: string): string[] {
  const errors: string[] = [];
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return ["SKILL.md must start with YAML frontmatter between --- lines"];
  const fields = new Map<string, string>();
  for (const line of match[1]!.split("\n")) {
    const pair = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (pair) fields.set(pair[1]!, pair[2]!);
  }
  const name = fields.get("name") ?? "";
  if (!name) errors.push("frontmatter has no name");
  else {
    if (name.length > 64) errors.push("name is longer than 64 characters");
    if (!SKILL_NAME.test(name)) errors.push(`name ${JSON.stringify(name)} must be lowercase letters, digits and single hyphens`);
    if (name !== dir) errors.push(`name ${JSON.stringify(name)} must equal its folder ${JSON.stringify(dir)}`);
  }
  const rawDescription = fields.get("description") ?? "";
  let description = rawDescription;
  if (rawDescription.startsWith("\"")) {
    try {
      description = JSON.parse(rawDescription) as string;
    } catch {
      errors.push("description is not a valid quoted string");
    }
  }
  if (!description.trim()) errors.push("frontmatter has no description");
  if (description.length > 1024) errors.push("description is longer than 1024 characters");
  return errors;
}
