// The TypeScript test of a fix plan, as text (design PR 10 section 4.8). An .mjs file run with `node --test`: no
// compiler, no Lockstep import, no network beyond the loopback server the test starts itself. The SDK is reached
// through its own base URL option; every request is recorded and answered 200 {}.
import { commentLines, EXPECTED_MARKER, NOT_SENT_MARKER, type ExpectedRequest } from "./marker.js";

export interface TsTestData {
  /** The test's name. */
  title: string;
  /** Comment lines at the top: what the finding is and where the expectation comes from. */
  header: readonly string[];
  /** The package name the test imports. */
  packageName: string;
  /** The client class the package exports. */
  entryExport: string;
  /** Constructor arguments, as JavaScript source that reads the loopback origin from `api.url`. */
  constructArgs: string;
  expected: ExpectedRequest;
}

export interface TsCallData extends TsTestData {
  /** The one call, as JavaScript source on `client`. */
  call: string;
}

export interface TsPresenceData extends TsTestData {
  /** The public call paths of the operation's region, as read. */
  region: readonly string[];
}

const PRELUDE = (data: TsTestData): string => `${commentLines("//", data.header)}
import { test } from "node:test";
import { createServer } from "node:http";

/** The package under test. In the SDK's own repository, point this at the built entry file instead. */
const PACKAGE = ${JSON.stringify(data.packageName)};
const ENTRY = ${JSON.stringify(data.entryExport)};
const EXPECTED = ${JSON.stringify(data.expected)};

function bodyKeys(text, type) {
  if (!text) return [];
  if (/json/i.test(type || "")) {
    try {
      const value = JSON.parse(text);
      return value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
    } catch {
      return [];
    }
  }
  if (/x-www-form-urlencoded/i.test(type || "")) return [...new URLSearchParams(text).keys()];
  return [];
}

async function loopback() {
  const seen = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url, "http://127.0.0.1");
      seen.push({ method: request.method, path: url.pathname, query: [...url.searchParams.keys()], body: bodyKeys(Buffer.concat(chunks).toString("utf8"), request.headers["content-type"]) });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(request.method === "HEAD" ? undefined : "{}");
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const close = () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); });
  return { url: \`http://127.0.0.1:\${server.address().port}\`, seen, close };
}

function shown(request) {
  const query = request.query.length ? \`?\${request.query.join("&")}\` : "";
  return \`\${request.method} \${request.path}\${query}\${request.body.length ? \` body {\${request.body.join(", ")}}\` : ""}\`;
}

function wanted() {
  const query = EXPECTED.query.length ? \` with query \${EXPECTED.query.join(", ")}\` : "";
  const body = EXPECTED.body.length ? \` with body fields \${EXPECTED.body.join(", ")}\` : "";
  return \`\${EXPECTED.method} \${EXPECTED.path}\${query}\${body}\`;
}

function matches(request) {
  if (String(request.method).toUpperCase() !== EXPECTED.method) return false;
  if (request.path !== EXPECTED.path && !EXPECTED.basePaths.some((base) => request.path === base + EXPECTED.path)) return false;
  return EXPECTED.query.every((name) => request.query.includes(name)) && EXPECTED.body.every((name) => request.body.includes(name));
}

function pick(mod) {
  for (const one of [mod, mod && mod.default]) if (one && typeof one[ENTRY] === "function") return one[ENTRY];
  if (mod && typeof mod.default === "function") return mod.default;
  throw new Error(\`${NOT_SENT_MARKER}: \${PACKAGE} exports no \${ENTRY}\`);
}

async function settle(value) {
  if (value && typeof value.then === "function") await value;
  else if (value && typeof value[Symbol.asyncIterator] === "function") for await (const _ of value) break;
}
`;

/** A call test: the method the reader found, called once; exactly one recorded request must match. */
export function tsCallTest(data: TsCallData): string {
  return `${PRELUDE(data)}
test(${JSON.stringify(data.title)}, async () => {
  const api = await loopback();
  try {
    const Client = pick(await import(PACKAGE));
    const client = new Client(${data.constructArgs});
    let error;
    try {
      await settle(${data.call});
    } catch (caught) {
      error = caught;
    }
    if (api.seen.length === 0) throw new Error(\`${NOT_SENT_MARKER}: no request reached the loopback server\${error ? \`; the call threw: \${error}\` : ""}\`);
    const hits = api.seen.filter(matches);
    if (hits.length !== 1) throw new Error(\`${EXPECTED_MARKER}: expected one \${wanted()}, sent \${hits.length}; recorded: \${api.seen.map(shown).join("; ")}\`);
  } finally {
    await api.close();
  }
});
`;
}

/**
 * A presence test: every public method of the operation's region (and of the objects those methods sit on, two
 * levels deep, at most 200) is called once with sample arguments; some recorded request must match. A method added
 * later is found the same way. EXPECTED_CALL lets the owner name the call when the walk cannot reach it.
 */
export function tsPresenceTest(data: TsPresenceData): string {
  return `${PRELUDE(data)}
const REGION = ${JSON.stringify(data.region)};
/** The owner may name the call here when the walk below cannot reach it: (client) => client.orders.listItems("x1"). */
const EXPECTED_CALL = undefined;

function owners(client) {
  const out = [];
  for (const path of REGION) {
    let owner = client;
    for (const part of path.split(".").slice(0, -1)) owner = owner == null ? owner : owner[part];
    if (owner && typeof owner === "object" && !out.includes(owner)) out.push(owner);
  }
  return out.length ? out : [client];
}

function methodsOf(value) {
  const names = new Set();
  for (let proto = value; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const name of Object.getOwnPropertyNames(proto)) if (name !== "constructor" && !name.startsWith("_")) names.add(name);
  }
  return [...names];
}

function targets(client) {
  const out = [];
  const seen = new Set();
  const queue = owners(client).map((owner) => [owner, 0]);
  while (queue.length && out.length < 200) {
    const [owner, depth] = queue.shift();
    if (seen.has(owner)) continue;
    seen.add(owner);
    for (const name of methodsOf(owner)) {
      let value;
      try {
        value = owner[name];
      } catch {
        continue;
      }
      if (typeof value === "function") out.push([owner, value]);
      else if (value && typeof value === "object" && depth < 1) queue.push([value, depth + 1]);
    }
  }
  return out.slice(0, 200);
}

test(${JSON.stringify(data.title)}, async () => {
  const api = await loopback();
  try {
    const Client = pick(await import(PACKAGE));
    const client = new Client(${data.constructArgs});
    const calls = targets(client).map(([owner, fn]) => () => fn.apply(owner, Array.from({ length: fn.length }, (_, index) => \`x\${index + 1}\`)));
    if (EXPECTED_CALL) calls.unshift(() => EXPECTED_CALL(client));
    for (const call of calls) {
      try {
        await settle(call());
      } catch {
        // A method that refuses sample arguments says nothing about the expected request.
      }
    }
    if (api.seen.length === 0) throw new Error(\`${NOT_SENT_MARKER}: no request reached the loopback server from \${calls.length} methods\`);
    if (!api.seen.some(matches)) throw new Error(\`${EXPECTED_MARKER}: no method sent \${wanted()}; recorded: \${api.seen.slice(0, 30).map(shown).join("; ")}\`);
  } finally {
    await api.close();
  }
});
`;
}
