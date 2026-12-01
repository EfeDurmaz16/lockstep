// Child process of test/targets-ledger-crash.test.ts. It creates one resource on the "API"
// through the proxy, says so on stdout, and then hangs until the test kills it. It never tears
// down: that is the point.
// argv: <dist dir> <spec> <upstream base URL> <run dir>
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const [dist, spec, baseUrl, runDir] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(join(dist, "src", file)).href);
const { openContract } = await load("contract/doc.js");
const { createRuntimeContext } = await load("runtime/context.js");
const { READ_ONLY_POLICY } = await load("targets/policy.js");
const { openLedger } = await load("targets/ledger.js");
const { liveTarget } = await load("targets/live.js");
const { startProxy } = await load("targets/proxy.js");

const contract = openContract(spec);
const runtime = createRuntimeContext({ cwd: runDir, processEnv: {}, cacheDir: join(runDir, "cache") });
const policy = { ...READ_ONLY_POLICY, mode: "sandbox-writes", hostAllow: ["127.0.0.1"], deletes: "own-resources", runTag: "crash-run" };
const ledger = openLedger(runDir);
const target = liveTarget({ kind: "live", baseUrl, policy, credentials: [] }, runtime);
const session = await startProxy({ target, contract, subject: "ts", ledger, budget: { sent: 0, startedMs: Date.now(), lastSentMs: 0 }, runtime });

session.begin("create-widget");
const response = await fetch(`${session.baseUrl}/widgets`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "left behind" }) });
const body = await response.json();
process.stdout.write(`CREATED ${response.status} ${body.id}\n`);
// No end(), no close(): the run dies here.
setInterval(() => {}, 1000);
