/**
 * A doc comment as data (design-pr6 4.6). Each writer renders it in its own
 * form: JSDoc, a Python docstring, Go `//` lines. Prose is the model's; the
 * writer only escapes what would end the comment early.
 */
export interface DocBlock {
  summary?: string;
  description?: string;
  params?: readonly { name: string; text: string }[];
  returns?: string;
  throws?: readonly { name: string; text: string }[];
  example?: { lang: string; code: string };
  deprecated?: string | true;
  route?: { method: string; path: string };
  see?: string;
  /** JSDoc only: no blank line between the summary, the description, the route and the tags (method docs, G6-08). */
  compact?: boolean;
}

/** Lines of one prose value. Prose is model input, not emitted text, so splitting it is not text patching. */
export function proseLines(text: string): string[] {
  const out = text.split("\n");
  while (out.length && out[out.length - 1]!.trim() === "") out.pop();
  while (out.length && out[0]!.trim() === "") out.shift();
  return out.map((line) => line.trimEnd());
}

/** Whether the block renders to nothing. */
export function isEmptyDoc(block: DocBlock): boolean {
  return !block.summary && !block.description && !block.params?.length && !block.returns && !block.throws?.length &&
    !block.example && block.deprecated === undefined && !block.route && !block.see;
}
