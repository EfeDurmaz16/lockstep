// Start lockstep serve, run trust + audit, never write LOCKSTEP_TOKEN to disk.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = "/Users/efebarandurmaz/oss/lockstep";
const scratch = resolve(root, "experiments/dogfood/scratch-maint");
const spec = resolve(scratch, "openapi.json");
const port = "18789";
const base = `http://127.0.0.1:${port}`;

function run(cmd, args, env) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: root, env, encoding: "utf8" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

function redact(text, token) {
  return token ? text.split(token).join("<LOCKSTEP_TOKEN>") : text;
}

const serve = spawn("pnpm", ["lockstep", "serve", spec, "--port", port], { cwd: root, encoding: "utf8" });
let buf = "";
let token = "";
const serveLines = [];

try {
  await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`serve did not print a URL in 15s\n${serveLines.join("\n")}\n${buf}`)), 15_000);
    const onData = (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const match = line.match(/LOCKSTEP_TOKEN=(\S+)/);
        if (match) {
          token = match[1] ?? "";
          serveLines.push("token env LOCKSTEP_TOKEN=<redacted>");
        } else {
          serveLines.push(line);
        }
        if (token && serveLines.some((item) => /reference server/i.test(item))) {
          clearTimeout(timer);
          done();
        }
      }
    };
    serve.stdout.on("data", onData);
    serve.stderr.on("data", onData);
    serve.on("error", fail);
    serve.on("close", (status) => {
      if (!token) fail(new Error(`serve exited ${status}\n${serveLines.join("\n")}\n${buf}`));
    });
  });
} catch (error) {
  serve.kill("SIGTERM");
  throw error;
}

writeFileSync(resolve(scratch, "logs/serve.redacted.log"), `${serveLines.join("\n")}\n`);

const env = { ...process.env, LOCKSTEP_TOKEN: token };
const trust = await run("pnpm", ["lockstep", "trust", spec, "--base-url", base, "--out", resolve(scratch, "trust")], env);
const audit = await run(
  "pnpm",
  ["lockstep", "audit", "--config", resolve(scratch, "lockstep.yaml"), "--base-url", base, "--out", resolve(scratch, "audit")],
  env,
);

writeFileSync(
  resolve(scratch, "logs/trust.out"),
  `exit=${trust.status}\n${redact(trust.stdout, token)}\n--- stderr ---\n${redact(trust.stderr, token)}\n`,
);
writeFileSync(
  resolve(scratch, "logs/audit.out"),
  `exit=${audit.status}\n${redact(audit.stdout, token)}\n--- stderr ---\n${redact(audit.stderr, token)}\n`,
);

serve.kill("SIGTERM");
await new Promise((done) => serve.on("close", done));

process.stdout.write(`serve_url=${base}\n`);
process.stdout.write(`trust_exit=${trust.status}\n`);
process.stdout.write(redact(trust.stdout, token));
process.stdout.write(`audit_exit=${audit.status}\n`);
process.stdout.write(redact(audit.stdout, token));
if (trust.stdout.includes(token) || audit.stdout.includes(token)) {
  throw new Error("token leaked to stdout");
}
