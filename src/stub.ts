/**
 * The init stub, and the rule that no judgment runs on it.
 *
 * When `lockstep init` finds no spec it writes a placeholder (`Customer API`,
 * `/things`) so the commands have something to read. `check` used to report PASS on
 * it, `audit` "0 findings", and `trust` exit 0, which taught a new user that green
 * means nothing. A stub is recognized three ways, and any one is enough:
 *
 * - the document carries `info.x-lockstep-stub: true` (written by init from now on),
 * - the document is the pre-marker template (its description sentence), or
 * - lockstep.yaml says `api.stub: true` and the spec being judged is `api.spec`.
 *
 * The project flag fails closed: if it is still set after api.spec was pointed at a
 * real file, the refusal says which line to delete.
 */
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseSpecText } from "./source/document.js";
import { parseYaml } from "./source/yaml.js";
import { CannotJudgeError } from "./exit-policy.js";

export const STUB_MARKER = "x-lockstep-stub";
/** The sentence the template carried before the marker existed. */
const LEGACY_STUB_SENTENCE = "Stub written by lockstep init.";

export type StubEvidence = "marker" | "legacy-template" | "project-flag";

export interface StubState {
  stub: boolean;
  evidence: StubEvidence[];
}

/** Cheap test first: most specs never mention the marker, so they are never parsed twice. */
const MARKER_TEXT = new RegExp(`["']?${STUB_MARKER}["']?\\s*:\\s*true\\b`);
const MARKER_LINE = new RegExp(`^\\s*["']?${STUB_MARKER}["']?\\s*:\\s*true\\b`, "m");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The marker set on `info` or the document root. Read from the parsed document, so a
 * stub saved as one-line JSON is found and a description that quotes the marker is
 * not. Text that does not parse falls back to the marker at the start of a line.
 */
function markerIsSet(text: string): boolean {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    const doc: unknown = parseSpecText(body);
    if (!isRecord(doc)) return false;
    return doc[STUB_MARKER] === true || (isRecord(doc.info) && doc.info[STUB_MARKER] === true);
  } catch {
    return MARKER_LINE.test(text);
  }
}

export function specTextIsStub(text: string): StubEvidence | undefined {
  if (MARKER_TEXT.test(text) && markerIsSet(text)) return "marker";
  if (text.includes(LEGACY_STUB_SENTENCE)) return "legacy-template";
  return undefined;
}

/** `api.stub` (or top-level `stub`) in a project file. Unreadable files are not stubs. */
export function projectStubFlag(configPath: string | undefined): boolean {
  if (!configPath || !existsSync(configPath)) return false;
  try {
    const text = readFileSync(configPath, "utf8");
    const raw = (configPath.endsWith(".json") ? JSON.parse(text) : parseYaml(text)) as
      | { stub?: unknown; api?: { stub?: unknown } }
      | null;
    return raw?.api?.stub === true || raw?.stub === true;
  } catch {
    return false;
  }
}

export function detectStub(input: {
  specPath: string;
  specText?: string;
  project?: { path: string; spec?: string };
}): StubState {
  const evidence: StubEvidence[] = [];
  const fromText = input.specText === undefined ? undefined : specTextIsStub(input.specText);
  if (fromText) evidence.push(fromText);
  const sameSpec = input.project?.spec !== undefined && resolve(input.project.spec) === resolve(input.specPath);
  if (sameSpec && projectStubFlag(input.project?.path)) evidence.push("project-flag");
  return { stub: evidence.length > 0, evidence };
}

export const ALLOW_STUB_FLAG = "--allow-stub";

/** One line for inspect and generate, which still run on a stub. */
export function stubWarning(absoluteSpecPath: string, cwd = process.cwd()): string {
  return `warning: ${shownPath(absoluteSpecPath, cwd)} is the placeholder lockstep init wrote, not your API. Results describe the stub.\n`;
}

/** A path under `cwd` prints relative; anything else prints as given. */
export function shownPath(path: string, cwd = process.cwd()): string {
  if (/^https?:\/\//i.test(path)) return path;
  const rel = relative(cwd, path);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : path;
}

/** Why a judgment refuses the stub and what to run instead. */
export function stubRefusal(command: string, absoluteSpecPath: string, state: StubState, cwd = process.cwd()): { reason: string; next: string[] } {
  const specPath = shownPath(absoluteSpecPath, cwd);
  const onlyFlag = state.evidence.length === 1 && state.evidence[0] === "project-flag";
  const reason = onlyFlag
    ? `lockstep.yaml marks api.spec as the init stub (api.stub: true), so ${command} has nothing real to judge`
    : `${specPath} is the placeholder lockstep init wrote, so ${command} has nothing real to judge`;
  const next = onlyFlag
    ? [
        `if ${specPath} is your real spec now, delete the api.stub line from lockstep.yaml`,
        `lockstep ${command} ${ALLOW_STUB_FLAG}   (run on the stub anyway)`,
      ]
    : [
        "put your OpenAPI or GraphQL file in this folder, then: lockstep init --force",
        "or set api.spec in lockstep.yaml to your spec path or URL and delete api.stub",
        `lockstep ${command} ${ALLOW_STUB_FLAG}   (run on the stub anyway)`,
      ];
  return { reason, next };
}

/**
 * Refuse to judge a stub unless `--allow-stub` was passed. Returns the stub state so
 * the caller can label a forced run.
 */
export function assertNotStub(
  command: string,
  input: { specPath: string; specText?: string; project?: { path: string; spec?: string } },
  allowStub: boolean,
  cwd = process.cwd(),
): StubState {
  const state = detectStub(input);
  if (state.stub && !allowStub) throw new CannotJudgeError({ command, ...stubRefusal(command, input.specPath, state, cwd) });
  return state;
}
