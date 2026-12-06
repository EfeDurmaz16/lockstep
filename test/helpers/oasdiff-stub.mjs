#!/usr/bin/env node
// A stand-in for the oasdiff binary in engine tests: it replays a changelog the pinned binary
// recorded (test/fixtures/change/oasdiff-pin) for the exact base and head bytes it is given, so the
// engine is exercised through a real child process without the 38 MB binary.
//
//   oasdiff-stub --version                       -> "oasdiff version <version>"
//   oasdiff-stub changelog <base> <head> -f json -> the recorded rows for that pair, exit 0
//
// A stub.json beside the invoked file may set { "version", "fixtures", "exit", "garbage", "sleepMs" }.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const self = process.argv[1] ? resolve(process.argv[1]) : fileURLToPath(import.meta.url);
const configPath = join(dirname(self), "stub.json");
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : {};
const version = config.version ?? "1.38.0";
const fixtures = config.fixtures ?? resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/change");
const args = process.argv.slice(2);

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (path) => (path.endsWith(".gz") ? gunzipSync(readFileSync(path)) : readFileSync(path));

/** [base file, head file, recorded changelog] for every pair the pinned binary recorded. */
function pairs() {
  const specs = join(fixtures, "oasdiff", "specs");
  const pin = join(fixtures, "oasdiff-pin");
  const out = [[join(specs, "acme-v1.yaml"), join(specs, "acme-v2.yaml"), join(pin, "acme.oasdiff.json")]];
  for (const name of readdirSync(join(pin, "singles"))) {
    const id = name.replace(/\.oasdiff\.json$/, "");
    out.push([join(specs, "acme-v1.yaml"), join(specs, `${id}.yaml`), join(pin, "singles", name)]);
  }
  out.push([join(pin, "intercom", "2.14.yaml.gz"), join(pin, "intercom", "2.16.yaml.gz"), join(pin, "intercom", "changelog.json.gz")]);
  const own = join(pin, "pairs");
  for (const name of existsSync(own) ? readdirSync(own) : []) {
    if (!name.endsWith(".oasdiff.json")) continue;
    const id = name.replace(/\.oasdiff\.json$/, "");
    out.push([join(own, `${id}.base.yaml`), join(own, `${id}.head.yaml`), join(own, name)]);
  }
  return out;
}

if (args[0] === "--version") {
  process.stdout.write(`oasdiff version ${version}\n`);
  process.exit(0);
}
if (args[0] !== "changelog" || args.length < 3) {
  process.stderr.write(`oasdiff-stub: unsupported arguments ${JSON.stringify(args)}\n`);
  process.exit(2);
}
if (config.sleepMs) await new Promise((done) => setTimeout(done, config.sleepMs));
if (config.exit !== undefined) {
  process.stderr.write("oasdiff-stub: failing on purpose\n");
  process.exit(config.exit);
}
if (config.garbage) {
  process.stdout.write("this is not json\n");
  process.exit(0);
}
const want = `${sha(readFileSync(args[1]))}:${sha(readFileSync(args[2]))}`;
for (const [base, head, recorded] of pairs()) {
  if (!existsSync(head)) continue;
  if (`${sha(read(base))}:${sha(read(head))}` !== want) continue;
  process.stdout.write(read(recorded));
  process.exit(0);
}
process.stderr.write(`oasdiff-stub: no recording for ${args[1]} -> ${args[2]}\n`);
process.exit(1);
