// lockstep explain <code>: what a finding code means, how to confirm it by hand, and how to fix it.
// The text is the code table's own (src/judge/codes.ts) through explainCode; `audit --explain`
// prints the same text for the codes of its findings.
import { CODES } from "../judge/codes.js";
import { explainCode } from "../verdict/explain.js";
import type { CommandContext } from "./registry.js";

function usage(): string {
  const codes = Object.values(CODES).map((info) => `  ${info.code.padEnd(28)} ${info.title}`);
  return ["Usage: lockstep explain <code> [<code>...]", "", "Codes:", ...codes, ""].join("\n");
}

export async function run({ argv }: CommandContext): Promise<number> {
  const codes = argv.filter((value) => !value.startsWith("-"));
  if (codes.length === 0) {
    process.stderr.write(usage());
    return 2;
  }
  const texts: string[] = [];
  for (const code of codes) {
    const text = explainCode(code);
    if (text === undefined) {
      process.stderr.write(`unknown code ${code}. Run lockstep explain with no code for the list.\n`);
      return 2;
    }
    texts.push(text);
  }
  process.stdout.write(texts.join("\n"));
  return 0;
}
