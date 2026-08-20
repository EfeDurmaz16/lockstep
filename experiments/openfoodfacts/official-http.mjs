import { spawn } from "node:child_process";
import { compare } from "../../dist/src/harness.js";

const BASE = "https://world.openfoodfacts.org";
const UA = "Lockstep/0.1 (https://github.com/EfeDurmaz16/lockstep)";
const BARCODE = "3017620422003";
const python = process.env.OFF_PYTHON ?? "/tmp/lockstep-polar-py311/bin/python";

async function httpGet(path) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json", "user-agent": UA },
  });
  const text = await response.text();
  try {
    return { status: response.status, ok: response.ok, body: JSON.parse(text) };
  } catch {
    return { status: response.status, ok: false, body: { error: "non-json" } };
  }
}

function runPython(code) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-c", code], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (status) => {
      if (status !== 0) reject(new Error(stderr.trim() || `python exited ${status}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

const http = await httpGet(`/api/v2/product/${BARCODE}.json?fields=code,product_name`);
const official = await runPython(`
import json, openfoodfacts
api = openfoodfacts.API(user_agent=${JSON.stringify(UA)})
print(json.dumps(api.product.get(${JSON.stringify(BARCODE)}, fields=["code", "product_name"])))
`);

const product = compare(
  [{
    surface: "http",
    step: "get product",
    ok: http.ok,
    status: http.status,
    value: http.body,
    request: { method: "GET", url: `${BASE}/api/v2/product/${BARCODE}.json?fields=code,product_name`, headers: { accept: "application/json" } },
  }],
  [{
    surface: "py",
    step: "get product",
    ok: true,
    status: 200,
    value: official,
    label: "openfoodfacts",
    request: { method: "GET", url: `${BASE}/api/v2/product/${BARCODE}.json?fields=code,product_name`, headers: { accept: "application/json" } },
  }],
  {},
);

const httpSearch = await httpGet("/api/v2/search?page_size=1&sort_by=product_name");
const officialSearch = await runPython(`
import json, openfoodfacts, requests
urls = []
_send = requests.Session.send
def send(self, request, **kwargs):
    urls.append(request.url)
    return _send(self, request, **kwargs)
requests.Session.send = send
api = openfoodfacts.API(user_agent=${JSON.stringify(UA)})
api.product.text_search("nutella", page_size=1)
print(json.dumps({"urls": urls}))
`);

const search = compare(
  [{
    surface: "http",
    step: "search",
    ok: httpSearch.ok,
    status: httpSearch.status,
    value: { ok: true },
    request: { method: "GET", url: `${BASE}/api/v2/search?page_size=1&sort_by=product_name`, headers: { accept: "application/json" } },
  }],
  [{
    surface: "py",
    step: "search",
    ok: true,
    status: 200,
    value: { ok: true },
    label: "openfoodfacts",
    request: { method: "GET", url: officialSearch.urls?.[0] ?? "", headers: { accept: "application/json" } },
  }],
  {},
);

process.stdout.write(
  `${JSON.stringify({
    package: "openfoodfacts 5.3.0",
    product: {
      httpStatus: http.status,
      httpKeys: http.body && typeof http.body === "object" ? Object.keys(http.body) : [],
      officialKeys: official && typeof official === "object" ? Object.keys(official) : [],
      ok: product.ok,
      cause: product.mismatches[0]?.cause ?? null,
      severity: product.mismatches[0]?.severity ?? null,
    },
    search: {
      httpStatus: httpSearch.status,
      officialUrl: officialSearch.urls?.[0] ?? null,
      ok: search.ok,
      cause: search.mismatches[0]?.cause ?? null,
      severity: search.mismatches[0]?.severity ?? null,
    },
  }, null, 2)}\n`,
);
process.exit(product.ok && search.ok ? 1 : 0);
