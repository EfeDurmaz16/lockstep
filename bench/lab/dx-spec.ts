export type DxSurface = "TS" | "PY" | "CLI" | "MCP" | "DOC" | "PKG";
export type DxKind = "standard" | "house" | "opinion";
export type DxCheckKind = "auto" | "human";

export interface DxRule {
  id: string;
  surface: DxSurface;
  title: string;
  kind: DxKind;
  checkKind: DxCheckKind;
  check: string;
}

const HEADING = /^((TS|PY|CLI|MCP|DOC|PKG)-\d+)\s+(.+)$/;

export function parseDxSpec(markdown: string): DxRule[] {
  const rules: DxRule[] = [];
  for (const chunk of markdown.split(/^### /m).slice(1)) {
    const match = (chunk.split("\n")[0] ?? "").trim().match(HEADING);
    if (!match) continue;
    const id = match[1]!;
    const surface = id.split("-")[0] as DxSurface;
    const title = match[3]!.trim();
    const kindLine = chunk.match(/\*\*Kind\.\*\*\s*(standard|house|opinion)/i);
    const checkLine = chunk.match(/\*\*Check\.\*\*\s*(.+)/);
    if (!kindLine || !checkLine) continue;
    const kind = kindLine[1]!.toLowerCase() as DxKind;
    if (kind === "opinion") continue;
    const check = checkLine[1]!.trim();
    const checkKind: DxCheckKind = /\bauto:/i.test(check) ? "auto" : "human";
    rules.push({ id, surface, title, kind, checkKind, check });
  }
  return rules;
}
