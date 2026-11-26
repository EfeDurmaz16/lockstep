// The read worker starts the python3 reader before the tree-sitter frontend and the evaluator run and collects it
// after (src/read/index.ts step 4), so a dual-read Python SDK pays for the slower of the two readers, not both.
// The asynchronous reader must answer exactly what the blocking one answers, and must make progress while the
// thread is busy: its file list goes in through a file, because a pipe is only written when the event loop runs.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listSourceFiles } from "../src/read/files.js";
import { legacyPythonFiles } from "../src/routes/extract.js";
import { extractPythonFiles, extractPythonFilesAsync } from "../src/routes/extract-python.js";

const hasPython = spawnSync("python3", ["--version"]).status === 0;

describe.skipIf(!hasPython)("the python3 reader off the thread", () => {
  const files = legacyPythonFiles(listSourceFiles(resolve("test/fixtures/read/python/stripe")).files, ["python"]);

  it("answers what the blocking reader answers", async () => {
    expect(files.length).toBeGreaterThan(0);
    const blocking = extractPythonFiles(files);
    expect(blocking?.candidates.length).toBeGreaterThan(0);
    expect(await extractPythonFilesAsync(files)).toEqual(blocking);
  });

  it("finishes while the thread is busy, before the thread lets go", async () => {
    // A file list past a pipe's 64 KB buffer: through stdin, python3 would get the rest only when the thread let go.
    const dir = mkdtempSync(join(tmpdir(), "lockstep-py-many-"));
    scratch.push(dir);
    const many = Array.from({ length: 900 }, (_, at) => {
      const rel = `pkg/${"resource_".repeat(12)}${at}.py`;
      mkdirSync(join(dir, "pkg"), { recursive: true });
      const body = Array.from({ length: 8 }, (_, n) => `def get_${at}_${n}(client, item_id):\n    return client.get(f"/items/${at}/{item_id}/parts/${n}", params={"page": 1})\n`).join("\n");
      writeFileSync(join(dir, rel), body);
      return { path: join(dir, rel), rel };
    });
    const alone = performance.now();
    const expected = extractPythonFiles(many);
    const once = performance.now() - alone;
    expect(expected?.candidates.length).toBeGreaterThan(0);
    const started = performance.now();
    const run = extractPythonFilesAsync(many);
    // Keep the thread busy for well past what python3 needs alone.
    while (performance.now() - started < once * 3 + 1000);
    const answered = performance.now();
    expect(await run).toEqual(expected);
    // python3 ran during the busy stretch: collecting its answer is not another full run.
    expect(performance.now() - answered).toBeLessThan(once / 2);
  }, 60_000);
});

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
