#!/usr/bin/env node
// Reads the names a published SDK gives each HTTP operation, straight from the
// installed package. No network, no execution of the package: text only.
//
//   node experiments/naming/extract-truth.mjs --packages <node_modules> [--only stripe,resend]
//
// Output: experiments/naming/truth/<api>.json, one row per (method, route).
// A route is written with `{}` for every path parameter so it joins to a spec
// whatever the spec calls the parameter.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const packages = flag("--packages");
const only = flag("--only")?.split(",");
if (!packages) {
  console.error("usage: extract-truth.mjs --packages <node_modules> [--only a,b]");
  process.exit(2);
}

const lowerFirst = (text) => (text ? text[0].toLowerCase() + text.slice(1) : text);
const camel = (text) => text.replace(/[-_]+([A-Za-z0-9])/g, (_, ch) => ch.toUpperCase());
/** `/v1/customers/${encodeURIComponent(id)}?${qs}` to `/v1/customers/{}`. */
const route = (template) => template.replace(/\$\{[^}]*\}/g, "{}").replace(/\?.*$/, "").replace(/\/+$/, "") || "/";
const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
const version = (name) => JSON.parse(readFileSync(join(packages, name, "package.json"), "utf8")).version;

/** Method bodies of a class-style source: name, then text up to the next method at the same indent. */
function methods(source, indent) {
  const pattern = new RegExp(`^${indent}(?:async )?([A-Za-z_$][\\w$]*)\\(([^)]*)\\) \\{$`, "gm");
  const marks = [...source.matchAll(pattern)].map((match) => ({ name: match[1], at: match.index }));
  return marks.map((mark, index) => ({ name: mark.name, body: source.slice(mark.at, marks[index + 1]?.at ?? source.length) }));
}

const extractors = {
  // stripe-node: resources/**/X.js, each method is one _makeRequest('VERB', `route`).
  stripe() {
    const root = join(packages, "stripe/cjs/resources");
    const rows = [];
    for (const file of walk(root).filter((name) => name.endsWith(".js"))) {
      const parts = relative(root, file).replace(/\.js$/, "").split("/").map(lowerFirst);
      if (parts[0] === "v2") continue;
      for (const method of methods(readFileSync(file, "utf8"), "    ")) {
        const call = /_makeRequest\('([A-Z]+)', [`'"]([^`'"]+)[`'"]/.exec(method.body);
        if (call) rows.push({ method: call[1], route: route(call[2]), name: [...parts, method.name].join(".") });
      }
    }
    return { sdk: "stripe", version: version("stripe"), family: "handwritten-style, generated in house", how: "cjs/resources/**: directory and file name are the resource chain, each method's _makeRequest call is the route", rows };
  },

  // resend: one bundle, classes whose methods call this.resend.<verb>(route).
  resend() {
    const source = readFileSync(join(packages, "resend/dist/index.mjs"), "utf8");
    const classes = [...source.matchAll(/^var ([A-Za-z0-9_$]+) = class(?: [A-Za-z0-9_$]+)? \{$/gm)].map((match) => ({ name: match[1], at: match.index }));
    const bodies = new Map(classes.map((cls, index) => [cls.name, source.slice(cls.at, classes[index + 1]?.at ?? source.length)]));
    const rows = [];
    const visit = (className, chain, seen) => {
      const body = bodies.get(className);
      if (!body || seen.has(className)) return;
      const next = new Set(seen).add(className);
      for (const child of body.matchAll(/this\.([A-Za-z0-9_]+) = new ([A-Za-z0-9_$]+)\(/g)) visit(child[2], [...chain, child[1]], next);
      for (const method of methods(body, "\t")) {
        const call = /this\.resend\.(get|post|patch|put|delete)\(([^,)]+)/.exec(method.body);
        if (!call) continue;
        let target = call[2].trim();
        if (!/^[`"']/.test(target)) {
          // `const url = qs ? `/emails?${qs}` : "/emails"`: the route is the last literal that starts with a slash.
          const literals = [...method.body.slice(0, call.index).matchAll(/[`"'](\/[^`"']*)[`"']/g)];
          if (!literals.length) continue;
          target = `"${literals.at(-1)[1]}"`;
        }
        // buildInboxPath() returns `/inboxes/<id or address>`; every inbox method prefixes its route with it.
        const template = target.slice(1, -1).replace("${inboxPath}", "/inboxes/${id}");
        rows.push({ method: call[1].toUpperCase(), route: route(template), name: [...chain, method.name].join(".") });
      }
    };
    const root = bodies.get("Resend") ?? "";
    for (const child of root.matchAll(/(?:this\.)?([A-Za-z0-9_]+) = new ([A-Za-z0-9_$]+)\(this\)/g)) visit(child[2], [child[1]], new Set());
    return { sdk: "resend", version: version("resend"), family: "handwritten", how: "dist/index.mjs: resource classes reached from the Resend client, each method's this.resend.<verb>() call is the route", rows };
  },

  // Stainless output: resources/**/x.js, methods call this._client.<verb>(route).
  ...Object.fromEntries(
    [["openai", "openai"], ["anthropic", "@anthropic-ai/sdk"]].map(([api, pkg]) => [api, () => {
      const root = join(packages, pkg, "resources");
      const rows = [];
      for (const file of walk(root).filter((name) => name.endsWith(".js") && !name.endsWith("index.js"))) {
        const parts = relative(root, file).replace(/\.js$/, "").split("/");
        // resources/chat/completions/completions.js and resources/chat/completions.js are the same resource.
        if (parts.length > 1 && parts.at(-1) === parts.at(-2)) parts.pop();
        const chain = parts.map(camel);
        for (const method of methods(readFileSync(file, "utf8"), "    ")) {
          const call = /this\._client\.(get|post|patch|put|delete|getAPIList)\((?:\(0, path_\d+\.path\) )?[`'"]([^`'"]+)[`'"]/.exec(method.body);
          if (!call) continue;
          rows.push({ method: call[1] === "getAPIList" ? "GET" : call[1].toUpperCase(), route: route(call[2]), name: [...chain, method.name].join(".") });
        }
      }
      return { sdk: pkg, version: version(pkg), family: "stainless-generated", how: "resources/**: the directory is the resource chain, each method's this._client.<verb>() call is the route", rows };
    }]),
  ),

  // twilio-node, API v2010: each file is one resource. The ContextImpl class
  // holds the item route and fetch/update/remove; the ListInstance function
  // holds the collection route and create/page. A parent names a child with a getter.
  twilio() {
    const root = join(packages, "twilio/lib/rest/api/v2010");
    const files = walk(root).filter((name) => name.endsWith(".js"));
    const sources = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
    /** ListInstance function name to the accessor a parent exposes it under, and that parent. */
    const parentOf = new Map();
    const ownList = new Map();
    for (const [file, text] of sources) {
      const own = /^function (\w+ListInstance)\(/m.exec(text)?.[1];
      if (own) ownList.set(file, own);
      for (const getter of text.matchAll(/get (\w+)\(\) \{\s*this\._\w+ =\s*this\._\w+ \|\|\s*\(0, \w+\.(\w+ListInstance)\)/g)) {
        parentOf.set(getter[2], { accessor: getter[1], parent: own });
      }
      for (const getter of text.matchAll(/Object\.defineProperty\(instance, "(\w+)", \{\s*get: function \w+\(\) \{\s*if \(!instance\._\w+\) \{\s*instance\._\w+ = \(0, \w+\.(\w+ListInstance)\)/g)) {
        parentOf.set(getter[2], { accessor: getter[1], parent: own });
      }
    }
    const chainOf = (list, seen = new Set()) => {
      // `client.calls` is `client.api.v2010.accounts(sid).calls`: the account is implied.
      if (list === "AccountListInstance") return ["accounts"];
      const up = parentOf.get(list);
      if (!up || seen.has(list)) return undefined;
      if (up.parent === "AccountListInstance") return [up.accessor];
      const head = up.parent ? chainOf(up.parent, new Set(seen).add(list)) : undefined;
      return head ? [...head, up.accessor] : undefined;
    };
    const rows = [];
    for (const [file, text] of sources) {
      const list = ownList.get(file);
      const chain = list ? chainOf(list) : undefined;
      if (!chain) continue;
      const context = /class \w+ContextImpl \{([\s\S]*?)\n\}\n/.exec(text)?.[1] ?? "";
      const itemUri = /this\._uri = `([^`]+)`/.exec(context)?.[1];
      const listUri = /instance\._uri = `([^`]+)`/.exec(text)?.[1];
      const verbs = { fetch: "GET", update: "POST", remove: "DELETE" };
      if (itemUri) {
        for (const [name, method] of Object.entries(verbs)) {
          if (new RegExp(`^    ${name}\\(`, "m").test(context)) rows.push({ method, route: route(`/2010-04-01${itemUri}`), name: [...chain, name].join(".") });
        }
      }
      if (listUri) {
        if (/instance\.create = function/.test(text)) rows.push({ method: "POST", route: route(`/2010-04-01${listUri}`), name: [...chain, "create"].join(".") });
        if (/instance\.page = function/.test(text)) rows.push({ method: "GET", route: route(`/2010-04-01${listUri}`), name: [...chain, "list"].join(".") });
        if (/instance\.fetch = function/.test(text)) rows.push({ method: "GET", route: route(`/2010-04-01${listUri}`), name: [...chain, "fetch"].join(".") });
      }
    }
    return { sdk: "twilio", version: version("twilio"), family: "handwritten-style, generated in house", how: "lib/rest/api/v2010/**: getters are the resource chain (the account is implied, as in client.calls), _uri is the route, fetch/update/remove/create/page are the methods", rows };
  },

  // Speakeasy output: src/sdk/*.ts classes call src/funcs/*.ts, which carry the route.
  polar() {
    const root = join(packages, "@polar-sh/sdk/src");
    const funcs = new Map();
    for (const file of readdirSync(join(root, "funcs"))) {
      const text = readFileSync(join(root, "funcs", file), "utf8");
      const path = /pathToFunc\("([^"]+)"\)/.exec(text);
      const method = /method: "([A-Z]+)"/.exec(text);
      if (path && method) funcs.set(file.replace(/\.ts$/, ""), { method: method[1], route: route(path[1].replace(/\{[^}]+\}/g, "{}")) });
    }
    const classes = new Map();
    for (const file of readdirSync(join(root, "sdk"))) {
      const text = readFileSync(join(root, "sdk", file), "utf8");
      for (const cls of text.matchAll(/export class (\w+) extends ClientSDK \{([\s\S]*?)\n\}/g)) classes.set(cls[1], cls[2]);
    }
    const rows = [];
    const visit = (className, chain, seen) => {
      const body = classes.get(className);
      if (!body || seen.has(className)) return;
      const next = new Set(seen).add(className);
      for (const getter of body.matchAll(/get (\w+)\(\): (\w+) \{/g)) visit(getter[2], [...chain, getter[1]], next);
      for (const method of body.matchAll(/async (\w+)\([\s\S]*?\{\s*return (?:unwrapAsync|unwrapResultIterator)\((\w+)\(/g)) {
        const hit = funcs.get(method[2]);
        if (hit) rows.push({ ...hit, name: [...chain, method[1]].join(".") });
      }
    };
    visit("Polar", [], new Set());
    return { sdk: "@polar-sh/sdk", version: version("@polar-sh/sdk"), family: "speakeasy-generated", how: "src/sdk/*.ts: getters are the resource chain, each method calls one src/funcs/*.ts, which carries the route", rows };
  },
};

mkdirSync(join(here, "truth"), { recursive: true });
for (const [api, extract] of Object.entries(extractors)) {
  if (only && !only.includes(api)) continue;
  const result = extract();
  const seen = new Set();
  const rows = result.rows
    .filter((row) => {
      const key = `${row.method} ${row.route} ${row.name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => `${left.route} ${left.method}`.localeCompare(`${right.route} ${right.method}`));
  const out = join(here, "truth", `${api}.json`);
  writeFileSync(out, `${JSON.stringify({ ...result, rows }, null, 1)}\n`);
  console.log(`${api}: ${rows.length} named operations from ${result.sdk} ${result.version}`);
}
