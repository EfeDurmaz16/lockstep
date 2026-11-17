/**
 * The part of gofmt the emitter needs: column alignment. gofmt aligns runs of
 * consecutive struct fields (name, type, tag) and keyed composite-literal
 * elements (key:, value). A comment or blank line ends a run. The emitter
 * writes one space everywhere and this pass pads the runs, so generated code
 * is `gofmt -l` clean without shelling out to a Go toolchain at generation
 * time (the output must be the same bytes on a machine without Go).
 *
 * go/printer also ends a keyed run when a key is longer than 40 columns and
 * its size ratio to the run exceeds 2.5. The emitter's keys are field names
 * and short scheme names, so this pass ends a run at any key over 40 instead.
 */

const KEYED = /^(\t+)((?:[A-Za-z_][A-Za-z0-9_]*)|(?:"(?:[^"\\]|\\.)*")): +(\S.*,)$/;
const FIELD = /^(\t+)([A-Za-z_][A-Za-z0-9_]*) +(\S+) +(`[^`]*`)$/;
const SMALL_KEY = 40;

type Row = { kind: "keyed"; indent: string; key: string; rest: string } | { kind: "field"; indent: string; name: string; type: string; tag: string };

function parse(line: string): Row | undefined {
  const field = FIELD.exec(line);
  if (field) return { kind: "field", indent: field[1]!, name: field[2]!, type: field[3]!, tag: field[4]! };
  const keyed = KEYED.exec(line);
  if (keyed && !/^(case|default|return|if|for|switch|go|defer)\b/.test(keyed[2]!)) {
    return { kind: "keyed", indent: keyed[1]!, key: keyed[2]!, rest: keyed[3]! };
  }
  return undefined;
}

function sameRun(a: Row, b: Row): boolean {
  if (a.kind !== b.kind || a.indent !== b.indent) return false;
  if (a.kind === "keyed" && b.kind === "keyed") return a.key.length <= SMALL_KEY && b.key.length <= SMALL_KEY;
  return true;
}

function render(run: Row[]): string[] {
  if (run[0]!.kind === "field") {
    const fields = run as Extract<Row, { kind: "field" }>[];
    const nameWidth = Math.max(...fields.map((row) => row.name.length));
    const typeWidth = Math.max(...fields.map((row) => row.type.length));
    return fields.map((row) => `${row.indent}${row.name.padEnd(nameWidth)} ${row.type.padEnd(typeWidth)} ${row.tag}`);
  }
  const keyed = run as Extract<Row, { kind: "keyed" }>[];
  const width = Math.max(...keyed.map((row) => row.key.length + 1));
  return keyed.map((row) => `${row.indent}${`${row.key}:`.padEnd(width)} ${row.rest}`);
}

/**
 * Whether a raw string is still open at the end of `line`. Backticks inside a
 * "..." string or a '...' rune do not open one (a query parameter named f`x
 * is spelled "f`x"), and the rest of the line after // is a comment.
 */
function rawOpenAfter(line: string, inRaw: boolean): boolean {
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (inRaw) {
      if (ch === "`") inRaw = false;
      i += 1;
    } else if (ch === "`") {
      inRaw = true;
      i += 1;
    } else if (ch === '"' || ch === "'") {
      i += 1;
      while (i < line.length && line[i] !== ch) i += line[i] === "\\" ? 2 : 1;
      i += 1;
    } else if (ch === "/" && line[i + 1] === "/") {
      return false;
    } else {
      i += 1;
    }
  }
  return inRaw;
}

/** Align gofmt columns. Idempotent: formatting formatted source changes nothing. */
export function goFormat(source: string): string {
  const lines = source.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
  const out: string[] = [];
  let run: Row[] = [];
  const flush = (): void => {
    if (run.length) out.push(...render(run));
    run = [];
  };
  let inRawString = false;
  for (const line of lines) {
    // A line inside a multi-line raw string is data, never code to align.
    if (inRawString) {
      flush();
      out.push(line);
      inRawString = rawOpenAfter(line, true);
      continue;
    }
    const opensRaw = rawOpenAfter(line, false);
    const row = opensRaw ? undefined : parse(line);
    if (row && (!run.length || sameRun(run[run.length - 1]!, row))) {
      run.push(row);
      continue;
    }
    flush();
    if (row) {
      run.push(row);
      continue;
    }
    out.push(line);
    inRawString = opensRaw;
  }
  flush();
  return out.join("\n");
}
