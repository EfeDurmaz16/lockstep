/**
 * Plants a lie in one native kit file for a "check must go red" test: replaces `from` with `to` in the one file
 * under `prefix` that holds it (sdk/resources/ for TypeScript, src/<pkg>/resources/ for Python, go/ for Go), and
 * throws when no file or more than one holds it, so a plant that no longer applies fails the test instead of
 * leaving the kit honest.
 */
export function plantLie(files: Record<string, string>, prefix: string | RegExp, from: string | RegExp, to: string): string {
  const holders = Object.keys(files).filter((path) => {
    if (typeof prefix === "string" ? !path.startsWith(prefix) : !prefix.test(path)) return false;
    const text = files[path] ?? "";
    return typeof from === "string" ? text.includes(from) : from.test(text);
  });
  if (holders.length !== 1) throw new Error(`plantLie: ${holders.length} files under ${prefix} hold ${String(from)}${holders.length ? `: ${holders.join(", ")}` : ""}`);
  const path = holders[0]!;
  const before = files[path]!;
  const after = typeof from === "string" ? before.split(from).join(to) : before.replace(from, to);
  if (after === before) throw new Error(`plantLie: ${path} did not change`);
  files[path] = after;
  return path;
}
