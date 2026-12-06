/**
 * examples/recordings.json (design-pr7 4.9 and 5.10, cut C6): what each example returned when `lockstep parity
 * --record` ran the `http` column against the stand-in. A generation reads the file as an input and prints a
 * recorded output only while the recording was made against the operation's current contract; no output is ever
 * made up. The file is sorted by example id and holds no date, so recording twice writes the same bytes.
 */
import type { Digest } from "../source/document.js";
import { isRecord, type JsonValue } from "../source/json.js";
import type { ExampleId, Recording, RecordingFile } from "./types.js";

export const RECORDINGS_SCHEMA = "lockstep.recordings/1" as const;
export const RECORDINGS_FILE = "examples/recordings.json";

function fail(why: string): never {
  throw new Error(`${RECORDINGS_FILE}: ${why}. Delete it or record it again with lockstep parity --record.`);
}

function recordingOf(id: string, value: unknown): Recording {
  if (!isRecord(value)) fail(`entry ${JSON.stringify(id)} is not an object`);
  const request = value.request;
  if (value.example !== id) fail(`entry ${JSON.stringify(id)} names example ${JSON.stringify(value.example)}`);
  if (typeof value.contract !== "string") fail(`entry ${JSON.stringify(id)} has no contract digest`);
  if (!isRecord(request) || typeof request.method !== "string" || typeof request.path !== "string" || typeof request.query !== "string") fail(`entry ${JSON.stringify(id)} has no request`);
  if (typeof value.status !== "number" || !Number.isInteger(value.status)) fail(`entry ${JSON.stringify(id)} has no status`);
  if (!("result" in value)) fail(`entry ${JSON.stringify(id)} has no result`);
  return {
    example: id,
    contract: value.contract as Digest,
    request: { method: request.method, path: request.path, query: request.query },
    status: value.status,
    result: value.result as JsonValue,
  };
}

/** The recordings file, checked: a file that is not one names what is wrong with it. */
export function parseRecordings(text: string): RecordingFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    fail(`not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!isRecord(value) || value.schema !== RECORDINGS_SCHEMA) fail(`not a ${RECORDINGS_SCHEMA} file`);
  if (typeof value.graph !== "string") fail("no graph digest");
  if (!isRecord(value.entries)) fail("no entries");
  const entries: Record<ExampleId, Recording> = {};
  for (const [id, entry] of Object.entries(value.entries)) entries[id] = recordingOf(id, entry);
  return { schema: RECORDINGS_SCHEMA, graph: value.graph as Digest, entries };
}

/** Sorts object keys so equal values print the same bytes. */
function sorted(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key]!)]));
}

/** The file's text: entries sorted by id, keys sorted, two-space JSON, no dates. */
export function formatRecordings(file: RecordingFile): string {
  const entries = Object.fromEntries(Object.keys(file.entries).sort().map((id) => {
    const recording = file.entries[id]!;
    return [id, { example: recording.example, contract: recording.contract, request: { method: recording.request.method, path: recording.request.path, query: recording.request.query }, status: recording.status, result: sorted(recording.result) }];
  }));
  return `${JSON.stringify({ schema: RECORDINGS_SCHEMA, graph: file.graph, entries }, null, 2)}\n`;
}

/** The recording when it was made against `contract`, the operation's current contract digest; else undefined. */
export function currentRecording(recording: Recording, contract: Digest): Recording | undefined {
  return recording.contract === contract ? recording : undefined;
}
