#!/usr/bin/env node
// A stand-in for the conformance suite's dist/index.js in bench's PR 7 gate tests: `server --url <url>
// --requirements <rev> --output-dir <dir>` sends initialize and writes one check, a success when the
// server calls itself "good".
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const value = (name) => argv[argv.indexOf(name) + 1];
const response = await fetch(value("--url"), { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: value("--requirements"), capabilities: {}, clientInfo: { name: "fake-suite", version: "1" } } }) });
const json = await response.json();
const ok = json?.result?.serverInfo?.name === "good";
const dir = join(value("--output-dir"), `server-initialize-${Date.now()}`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "checks.json"), JSON.stringify([{ id: "server-initialize", name: "initialize", description: "", status: ok ? "SUCCESS" : "FAILURE", timestamp: new Date().toISOString() }]));
process.exit(ok ? 0 : 1);
