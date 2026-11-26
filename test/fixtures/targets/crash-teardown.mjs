// Child process of test/targets-ledger-crash.test.ts: what `check --teardown <run dir>` does.
// A fresh process opens the ledger a killed run left, and removes what is pending through a
// control session, so every delete passes the same admission function.
// argv: <dist dir> <spec> <upstream base URL> <run dir>
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const [dist, spec, baseUrl, runDir] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(join(dist, "src", file)).href);
const { openContract } = await load("contract/doc.js");
const { createRuntimeContext } = await load("runtime/context.js");
const { READ_ONLY_POLICY } = await load("targets/policy.js");
const { closeLedger, openLedger, removalRequest, teardown } = await load("targets/ledger.js");
const { liveTarget } = await load("targets/live.js");
const { startProxy } = await load("targets/proxy.js");

const contract = openContract(spec);
const runtime = createRuntimeContext({ cwd: runDir, processEnv: {}, cacheDir: join(runDir, "cache") });
const policy = { ...READ_ONLY_POLICY, mode: "sandbox-writes", hostAllow: ["127.0.0.1"], deletes: "own-resources", runTag: "teardown-run" };
const ledger = openLedger(runDir);
const before = ledger.pending();
const target = liveTarget({ kind: "live", baseUrl, policy, credentials: [] }, runtime);
const control = await startProxy({ target, contract, subject: "control", ledger, budget: { sent: 0, startedMs: Date.now(), lastSentMs: 0 }, runtime });

let n = 0;
const report = await teardown(ledger, async (operationKey, path) => {
  const removal = removalRequest(operationKey, path);
  if (!removal) return undefined;
  control.begin(`teardown-${n++}`);
  const response = await fetch(`${control.baseUrl}${removal.path}`, { method: removal.method });
  await response.arrayBuffer();
  const records = await control.end();
  return records[0]?.exchange;
});
// A delete of something the ledger does not hold is still refused in this process.
control.begin("not-ours");
const stray = await fetch(`${control.baseUrl}/widgets/w_theirs`, { method: "DELETE" });
await stray.arrayBuffer();
await control.end();

process.stdout.write(`${JSON.stringify({ before: before.map((entry) => entry.id), report, pending: ledger.pending().map((entry) => entry.id), stray: [stray.status, stray.headers.get("x-lockstep-refused")] })}\n`);
await control.close();
closeLedger(ledger);
