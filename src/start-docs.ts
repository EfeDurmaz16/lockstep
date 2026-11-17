import { BIN_NAME, leadStartCommand, PACKAGE_NAME, REGISTRY_START_LIVE, tarballName } from "./product.js";

/** Who the docs must start: the package, its command, the version a tarball
 * carries, and whether the registry line is live yet. */
export interface StartIdentity {
  packageName: string;
  binName: string;
  version: string;
  registryLive: boolean;
}

export function productIdentity(version: string): StartIdentity {
  return { packageName: PACKAGE_NAME, binName: BIN_NAME, version, registryLive: REGISTRY_START_LIVE };
}

/** One `npx ... <bin> init` line found in a page. */
export interface StartLine {
  text: string;
  /** What npx installs: a registry name or a tarball path. */
  packageSpec: string;
  bin: string;
}

const FENCE = /^(`{3,}|~{3,})/;

/** First non-empty line of the first fenced code block, trimmed. */
export function firstFencedLine(markdown: string): string | undefined {
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const open = FENCE.exec(line.trim());
    if (fence === undefined) {
      if (open) fence = open[1];
      continue;
    }
    if (line.trim().startsWith(fence)) return undefined;
    if (line.trim()) return line.trim();
  }
  return undefined;
}

/** The body of a `## <heading>` section, up to the next level 1 or 2 heading
 * outside a code block (a `# comment` in a bash block is not a heading). */
export function markdownSection(markdown: string, heading: string): string | undefined {
  const lines = markdown.split(/\r?\n/);
  let fence: string | undefined;
  let start: number | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const open = FENCE.exec(line.trim());
    if (fence !== undefined) {
      if (line.trim().startsWith(fence)) fence = undefined;
      continue;
    }
    if (open) {
      fence = open[1];
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      if (start !== undefined) return lines.slice(start, index).join("\n");
      if (line.trim() === `## ${heading}`) start = index + 1;
    }
  }
  return start === undefined ? undefined : lines.slice(start).join("\n");
}

/** Every `npx [--yes] [--package <spec>] <bin> init` in a page. */
export function startLines(markdown: string): StartLine[] {
  const found: StartLine[] = [];
  for (const match of markdown.matchAll(/\bnpx((?:[ \t]+[^\s`]+)*?)[ \t]+init\b/g)) {
    const args = (match[1] ?? "").trim().split(/[ \t]+/).filter(Boolean);
    let packageSpec: string | undefined;
    let bin: string | undefined;
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index]!;
      if (arg === "--yes" || arg === "-y") continue;
      if (arg === "--package" || arg === "-p") packageSpec = args[++index];
      else if (arg.startsWith("--package=")) packageSpec = arg.slice("--package=".length);
      else if (bin === undefined) bin = arg;
    }
    if (bin === undefined) continue;
    found.push({ text: match[0], packageSpec: packageSpec ?? bin, bin });
  }
  return found;
}

/** Problems with one start line: it must install this package (by name, or a
 * tarball of this version) and run this command. */
function startLineProblem(line: StartLine, identity: StartIdentity): string | undefined {
  if (line.packageSpec.endsWith(".tgz")) {
    const file = line.packageSpec.split("/").at(-1);
    const expected = tarballName(identity.version, identity.packageName);
    if (file !== expected) return `${line.text} installs ${file}; package.json makes ${expected}`;
  } else if (line.packageSpec !== identity.packageName) {
    return `${line.text} starts the npm package ${line.packageSpec}, not ${identity.packageName}`;
  }
  if (line.bin !== identity.binName) return `${line.text} runs ${line.bin}, not ${identity.binName}`;
  return undefined;
}

/** README's Install section and docs/install.md must each open their first
 * code block with the lead start command, and every start line on either page
 * must start this package. A missing page is a problem. */
export function checkStartDocs(pages: { readme?: string; install?: string }, identity: StartIdentity): string[] {
  const lead = leadStartCommand(identity.version, identity);
  const problems: string[] = [];
  const leads: Array<[string, string | undefined, string | undefined]> = [
    ["docs/install.md", pages.install, pages.install],
    ["README.md Install", pages.readme, pages.readme === undefined ? undefined : markdownSection(pages.readme, "Install")],
  ];
  for (const [name, page, scope] of leads) {
    if (page === undefined) problems.push(`${name.split(" ")[0]} is missing`);
    else if (scope === undefined) problems.push(`README.md has no "## Install" section`);
    else {
      const first = firstFencedLine(scope);
      if (first !== lead) problems.push(`${name} leads with ${first ?? "no code block"}; expected ${lead}`);
    }
  }
  for (const [path, page] of [["README.md", pages.readme], ["docs/install.md", pages.install]] as const) {
    for (const line of startLines(page ?? "")) {
      const problem = startLineProblem(line, identity);
      if (problem) problems.push(`${path}: ${problem}`);
    }
  }
  return problems;
}
