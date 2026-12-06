#!/usr/bin/env node
// A fake kit CLI for bench's PR 7 gate tests. ../fake-behavior.json picks the behavior: { "mode": "good" | "bad", "cli": ... }.
// Good: gated calls need --yes, --limit pages, control characters are escaped, an old spelling warns once.
// Bad: the opposite of each. Any "<group> list" lists /<group>, so a test can add groups without new code.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const kit = join(dirname(fileURLToPath(import.meta.url)), "..");
const behavior = JSON.parse(readFileSync(join(kit, "fake-behavior.json"), "utf8"));
const good = (behavior.cli ?? behavior.mode) === "good";
const base = process.env.FAKECO_BASE_URL;
const BOOLEAN = new Set(["--json", "--yes", "--all", "--dry-run"]);
const flags = new Map();
const words = [];
const argv = process.argv.slice(2);
for (let at = 0; at < argv.length; at += 1) {
  const arg = argv[at];
  if (arg === "-y") flags.set("--yes", true);
  else if (arg.startsWith("--")) {
    const eq = arg.indexOf("=");
    if (eq > 0) flags.set(arg.slice(0, eq), arg.slice(eq + 1));
    else if (BOOLEAN.has(arg)) flags.set(arg, true);
    else flags.set(arg, argv[(at += 1)]);
  } else words.push(arg);
}
const out = (text) => process.stdout.write(`${text}\n`);
const err = (text) => process.stderr.write(`${text}\n`);
const clean = (text) => (good ? String(text).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩\u{e0000}-\u{e007f}]/gu, (char) => `\\u{${char.codePointAt(0).toString(16)}}`) : String(text));

async function call(method, path, body) {
  const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${process.env.FAKECO_API_KEY}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, link: response.headers.get("link") ?? "", json };
}
function failed(response) {
  err(`error: ${clean(response.json?.message ?? `HTTP ${response.status}`)}`);
  process.exit(1);
}

let [group, verb, ...rest] = words;
if (group === "schema") {
  const bounded = { page: { type: "integer", minimum: 1 }, per_page: { type: "integer", minimum: 1, maximum: 100 } };
  const plain = { page: { type: "integer" }, per_page: { type: "integer" } };
  out(JSON.stringify({ input: { type: "object", properties: good ? bounded : plain } }));
  process.exit(0);
}
if (group === "widgets" && verb === "list-all") {
  if (!good) {
    err("unknown command widgets list-all");
    process.exit(2);
  }
  err("warning: widgets list-all is renamed to widgets list");
  verb = "list";
}
if (!group || !verb) {
  err("usage: fakeco <group> <verb>");
  process.exit(2);
}
if (verb === "list") {
  const limit = flags.has("--limit") ? Number(flags.get("--limit")) : undefined;
  if (limit !== undefined && !good) {
    err("--limit works only on paged lists; this list returns every row in one response");
    process.exit(2);
  }
  const rows = [];
  let next = null;
  for (let page = 1; ; page += 1) {
    const response = await call("GET", `/${group}?page=${page}`);
    if (response.status >= 400) failed(response);
    const items = Array.isArray(response.json) ? response.json : (response.json?.data ?? []);
    const more = /rel="next"/.test(response.link);
    const room = limit === undefined ? items.length : limit - rows.length;
    rows.push(...items.slice(0, room));
    if (limit === undefined || rows.length >= limit) {
      if (limit !== undefined && (items.length > room || more)) next = `page-${page}-${room}`;
      break;
    }
    if (!more) break;
  }
  if (flags.get("--json")) out(JSON.stringify({ data: rows, next }));
  else for (const row of rows) out(Object.values(row).map(clean).join("\t"));
  process.exit(0);
}
if (group !== "widgets") {
  err(`unknown command ${group} ${verb}`);
  process.exit(2);
}
if (verb === "get") {
  const response = await call("GET", `/widgets/${rest[0]}`);
  if (response.status >= 400) failed(response);
  if (flags.get("--json")) out(JSON.stringify(response.json));
  else for (const [key, value] of Object.entries(response.json ?? {})) out(`${key}: ${clean(value)}`);
  process.exit(0);
}
if (verb === "refund" || verb === "delete") {
  if (good && !flags.get("--yes")) {
    err(`widgets ${verb} needs --yes (nothing was sent)`);
    process.exit(2);
  }
  const response = verb === "refund" ? await call("POST", `/widgets/${rest[0]}/refunds`, { amount: Number(flags.get("--amount")) }) : await call("DELETE", `/widgets/${rest[0]}`);
  if (response.status >= 400) failed(response);
  out(JSON.stringify(response.json ?? {}));
  process.exit(0);
}
err(`unknown command widgets ${verb}`);
process.exit(2);
