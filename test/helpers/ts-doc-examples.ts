// Reads the TSDoc examples out of a generated sdk.ts, for tests that compile them against the SDK.

/**
 * Every TSDoc `@example` in a generated sdk.ts, as code a reader would paste: the
 * comment gutter removed and the escaped terminator restored. Used to compile the
 * examples against the SDK they document.
 */
export function tsDocExamples(sdk: string): string[] {
  const out: string[] = [];
  const lines = sdk.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*\* @example\s*$/.test(lines[index]!)) continue;
    const body: string[] = [];
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (/^\s*\*\/\s*$/.test(line) || /^\s*\* @/.test(line)) break;
      body.push(line.replace(/^\s*\*( |$)/, ""));
    }
    index -= 1;
    out.push(body.join("\n").replace(/\*\\\//g, "*/"));
  }
  return out;
}

/** A TypeScript module that calls every example against a declared client, for a strict compile. */
export function tsDocExamplesModule(sdk: string, className: string): string {
  const examples = tsDocExamples(sdk);
  const imports = [className, ...(/^export class Upload\b/m.test(sdk) ? ["Upload"] : [])];
  return [
    `import { ${imports.join(", ")} } from "./sdk.ts";`,
    `declare const client: ${className};`,
    ...examples.map((example, index) => `export async function example${index}(): Promise<void> {\n${example}\n}`),
    "",
  ].join("\n");
}
