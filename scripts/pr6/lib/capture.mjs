// `node --import scripts/pr6/lib/capture.mjs dist/src/cli.js generate ...`: records the first arguments each
// legacy Python and Go runtime template function is called with, and writes them as JSON to $PR6_CAPTURE_OUT
// when the process exits. A module hook appends a wrapper to the built template module as it loads; the
// wrapper reassigns the function bindings, which the live ESM exports follow. Neither the template source nor
// the built file on disk changes. Functions in a context (the Python `opt` renderer) are recorded by what
// they return for the probe "X". Used by render-legacy-runtime.mjs only.
import { writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

export const TARGETS = {
  "/dist/src/py-sdk/runtime.js": ["versionModule", "constantsModule", "typesModule", "utilsModule", "exceptionsModule", "streamingModule", "baseClientModule"],
  "/dist/src/go/runtime.js": ["goClientFile", "goErrorsFile", "goParamsFile", "goTypesFile", "goPaginationFile", "goStreamFile", "goFormFile"],
};

const out = process.env.PR6_CAPTURE_OUT;
const seen = {};

function plain(value) {
  if (typeof value === "function") return { $fn: value("X") };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  return value;
}

globalThis.__pr6Capture = (module, name, args) => {
  const key = `${module}#${name}`;
  if (!(key in seen)) seen[key] = plain(args);
};

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    const target = Object.keys(TARGETS).find((suffix) => url.endsWith(suffix));
    if (!target) return result;
    const wrap = TARGETS[target]
      .map((name) => `{ const original = ${name}; ${name} = function (...args) { globalThis.__pr6Capture?.(${JSON.stringify(target)}, ${JSON.stringify(name)}, args); return original.apply(this, args); }; }`)
      .join("\n");
    return { ...result, source: `${String(result.source)}\n${wrap}\n` };
  },
});

process.on("exit", () => {
  if (out) writeFileSync(out, `${JSON.stringify(seen, null, 2)}\n`);
});
