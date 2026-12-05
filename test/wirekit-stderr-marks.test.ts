import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STDERR_MARK } from "../src/wirekit/protocol.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { startWorker, type LoadSpec } from "../src/wirekit/worker.js";

// stdout and stderr are two pipes, so a host's reply can reach the runner before the stderr its call wrote (the
// Go host's "chatty sdk line" test lost that race on CI). A host that writes stderr marks makes the runner hand
// the reply over only once the mark, and so everything the call wrote to stderr before it, has arrived. The fake
// host below makes the race certain: it answers first and writes the call's stderr and its mark 300 ms later.
let server: RecordingServer;
let dir: string;

beforeAll(async () => {
  server = await startRecordingServer();
  dir = mkdtempSync(join(tmpdir(), "wirekit-marks-"));
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function lateStderrHost(marks: boolean): LoadSpec["hostCommand"] {
  const file = join(dir, `late-stderr-${marks}.mjs`);
  writeFileSync(
    file,
    [
      'import { createInterface } from "node:readline";',
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      "  const m = JSON.parse(line);",
      `  const mark = () => (${JSON.stringify(marks)} ? process.stderr.write("\\n" + ${JSON.stringify(STDERR_MARK)} + m.id + "\\n") : undefined);`,
      '  const out = (o) => { mark(); process.stdout.write(JSON.stringify({ v: 1, id: m.id, ...o }) + "\\n"); };',
      `  if (m.type === "hello") out({ type: "ready", language: "ts", runtime: "fake", host: "fake/1", modes: ["call"], stderrMarks: ${marks} });`,
      '  else if (m.type === "load") out({ type: "loaded", operations: 1, missing: [] });',
      '  else if (m.type === "call") {',
      '    // The reply first, the call\'s stderr and its mark 300 ms later: the order a slow stderr pipe can deliver.',
      '    process.stdout.write(JSON.stringify({ v: 1, id: m.id, type: "result", callId: m.callId, outcome: { kind: "value", value: { ok: true } }, ms: 1 }) + "\\n");',
      '    setTimeout(() => { process.stderr.write("chatty sdk line\\n"); mark(); }, 300);',
      "  }",
      '  else if (m.type === "close") { out({ type: "closed" }); process.exit(0); }',
      "});",
    ].join("\n"),
  );
  return { command: process.execPath, args: [file] };
}

const spec = (marks: boolean): LoadSpec => ({
  target: "ts",
  entry: dir,
  bindings: { "GET /noise": { kind: "ts", path: ["noise"], params: "positional" } } as unknown as LoadSpec["bindings"],
  hostCommand: lateStderrHost(marks),
});

describe("wirekit stderr marks", () => {
  it("hands a reply over only after the stderr its call wrote, when the host marks stderr", async () => {
    const worker = await startWorker(server, spec(true), { callTimeoutMs: 10_000 });
    try {
      const result = await worker.call("GET /noise", {});
      expect(result.outcome).toMatchObject({ kind: "value", value: { ok: true } });
      expect(worker.stderr()).toContain("chatty sdk line");
      expect(worker.stderr()).not.toContain(STDERR_MARK);
    } finally {
      await worker.close();
    }
  });
});
