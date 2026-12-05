/**
 * Agent Skills frontmatter (agentskills.io): the name rule, the frontmatter writer and the validator the gate reads
 * (moved from src/llms-txt.ts by design-pr7 7.2; behavior unchanged).
 */
import { exampleFence } from "./include.js";
import { oneLine } from "./llms.js";
import { contractOf, minimalId, type DocsInput } from "./pages.js";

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

/* ------------------------------------------------------------------------
 * skills/<name>/SKILL.md (design-pr7 5.11): one skill per docs page. Every command line and call is an include of
 * a tested example.
 * --------------------------------------------------------------------- */

/** Commands a skill lists before it points at its reference page. */
const SKILL_COMMANDS_MAX = 16;

export function skillFiles(input: DocsInput): Array<{ path: string; text: string }> {
  const { identity } = input.model;
  const taken = new Set<string>();
  return input.pages.map((page) => {
    const base = skillName(`${identity.slug}-${page.slug}`);
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, 64 - String(n).length - 1).replace(/-+$/, "")}-${n}`;
    taken.add(name);
    const contracts = page.operations.map((row) => contractOf(input, row));
    const verbs = [...new Set(contracts.map((contract) => contract.canonical.verb.join(" ")))].slice(0, 4);
    const description = `${verbs.length ? `${verbs.join(", ")} ` : "Call "}${identity.product} ${page.title} with the ${identity.bins.cli} CLI, the TypeScript SDK, the Python SDK or the ${identity.bins.mcp} MCP server. Use when a task involves ${identity.product} ${page.title}.`;
    const listed = page.operations.slice(0, SKILL_COMMANDS_MAX).map((row) => {
      const contract = contractOf(input, row);
      const command = contract.names.cli ? `\`${identity.bins.cli} ${row.cli.path.join(" ")}\`` : `\`client.${contract.names.ts?.path.join(".") ?? row.key}()\``;
      return `- ${command}: \`${row.method.toUpperCase()} ${row.path}\`${contract.prose.summary ? `, ${contract.prose.summary.replace(/\s+/g, " ").trim()}` : ""}`;
    });
    const first = contracts.find((contract) => input.examples.snippet(minimalId(contract), "cli") !== undefined) ?? contracts[0];
    const examples = first ? (["cli", "ts"] as const).map((lang) => exampleFence(input.examples, minimalId(first), lang)).filter((fence): fence is string => fence !== undefined) : [];
    const text = [
      renderSkillFrontmatter({ name, description }),
      `# ${identity.product} ${page.title}`,
      "",
      `The CLI and the SDKs read the key from \`${identity.credentialEnv}\`; never print it. Path parameters are positional, in path order. Do not invent an identifier: find it with a list command, or ask.`,
      "",
      ...listed,
      ...(page.operations.length > listed.length ? [`- ${page.operations.length - listed.length} more in the reference page.`] : []),
      "",
      ...(examples.length ? ["Example:", "", ...examples.flatMap((fence) => [fence, ""])] : []),
      `Full parameters: \`reference/${page.slug}.md\`.`,
    ].join("\n");
    return { path: `skills/${name}/SKILL.md`, text: `${text.trimEnd()}\n` };
  });
}
