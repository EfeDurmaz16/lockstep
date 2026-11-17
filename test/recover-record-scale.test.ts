// The recorder must stay linear: a real integration suite sends thousands of
// requests with sizable bodies and a fresh token per test. Writing the whole
// HAR per exchange made each request slower than the last (57 ms per request
// at 500 exchanges, 22x direct) until client timeouts failed the suite.
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recoverFrom } from "../src/recover/command.js";
import { harFromJournal, startRecorder } from "../src/recover/proxy.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-recover-scale-"));
let upstream: ReturnType<typeof createServer>;
let target = "";
const page = JSON.stringify({ data: Array.from({ length: 160 }, (_, index) => ({ id: `ord_${index}`, status: "shipped", note: "x".repeat(60) })) });

beforeAll(async () => {
  upstream = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(page);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
  const address = upstream.address();
  target = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

async function timed(base: string, from: number, count: number): Promise<number[]> {
  const times: number[] = [];
  for (let index = from; index < from + count; index += 1) {
    const started = performance.now();
    const response = await fetch(`${base}/v1/orders?page=${index}`, { headers: { authorization: `Bearer tok_${index}_rotating_abcdef` } });
    await response.arrayBuffer();
    times.push(performance.now() - started);
  }
  return times;
}

const mean = (list: number[]): number => list.reduce((sum, value) => sum + value, 0) / list.length;

describe("lockstep record at scale", () => {
  it("keeps per-request overhead flat over 1,000 exchanges with 16 KB bodies and rotating tokens", async () => {
    const direct = mean(await timed(target, 0, 100));
    const out = join(scratch, "scale.har");
    const recorder = await startRecorder({ target, out });
    const times = await timed(recorder.url, 0, 1000);
    expect(existsSync(`${out}.journal.ndjson`)).toBe(true);
    const har = await recorder.close();
    const first = mean(times.slice(0, 200));
    const last = mean(times.slice(-200));
    // Linear: the last 200 requests cost about what the first 200 did. Quadratic writes fail this by 10x or more.
    expect(last, `first ${first.toFixed(2)} ms, last ${last.toFixed(2)} ms`).toBeLessThan(first * 3 + 2);
    expect(mean(times), `direct ${direct.toFixed(2)} ms`).toBeLessThan(direct + 10);
    expect(har.log.entries).toHaveLength(1000);
    const text = readFileSync(out, "utf8");
    expect(JSON.parse(text).log.entries).toHaveLength(1000);
    expect(text).not.toContain("tok_999_rotating_abcdef");
    expect(existsSync(`${out}.journal.ndjson`)).toBe(false);
  }, 120_000);

  it("leaves a journal a killed run can still be recovered from", async () => {
    const out = join(scratch, "killed.har");
    const recorder = await startRecorder({ target, out });
    await timed(recorder.url, 0, 3);
    // Let the async journal writes land, then read it as a crashed run would leave it.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const doc = harFromJournal(readFileSync(`${out}.journal.ndjson`, "utf8"));
    expect(doc.log.entries).toHaveLength(3);
    expect(JSON.stringify(doc)).not.toContain("tok_1_rotating_abcdef");
    const { copyFileSync } = await import("node:fs");
    const left = join(scratch, "left-behind.journal.ndjson");
    copyFileSync(`${out}.journal.ndjson`, left);
    const report = await recoverFrom({ sdks: [], har: [left], postman: [], docs: [] });
    expect(Object.keys((report.document as { paths: Record<string, unknown> }).paths)).toEqual(["/v1/orders"]);
    await recorder.close();
  });

  it("forwards a body over --max-body without storing it", async () => {
    const recorder = await startRecorder({ target, maxBody: 1024 });
    await timed(recorder.url, 0, 1);
    const har = await recorder.close();
    expect(har.log.entries[0]!.response.content.text).toBeUndefined();
    expect(recorder.oversized).toBe(1);
  });
});
