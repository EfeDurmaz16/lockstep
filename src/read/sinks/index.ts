// Every sink row the evaluator knows, in one list, and the rows that apply to one source: the rows of
// its language family, with the rows of a generator's runtime kept only when that generator was
// detected. Each language's rows live in sinks/<language>.ts; src/read/index.ts never names a language's row list.
import type { LanguageId } from "../../lang.js";
import { sinkRowsFor } from "../eval/callgraph.js";
import type { GeneratorInfo } from "../inputs.js";
import { CSHARP_SINKS } from "./csharp.js";
import { GO_SINKS } from "./go.js";
import { JAVA_SINKS } from "./java.js";
import { PHP_SINKS } from "./php.js";
import { PYTHON_SINKS } from "./python.js";
import { RUBY_SINKS } from "./ruby.js";
import { TS_SINKS } from "./ts.js";
import type { SinkRow } from "./types.js";

export const SINKS: readonly SinkRow[] = [...TS_SINKS, ...PYTHON_SINKS, ...GO_SINKS, ...JAVA_SINKS, ...PHP_SINKS, ...RUBY_SINKS, ...CSHARP_SINKS];

/** Generators whose runtime rows read the same calls: Castiron SDKs run the Stainless runtime. */
const SAME_RUNTIME: Readonly<Record<string, readonly string[]>> = {
  castiron: ["castiron", "stainless"],
  stainless: ["stainless", "castiron"],
  "swagger-codegen": ["swagger-codegen", "openapi-generator"],
  "openapi-generator": ["openapi-generator", "swagger-codegen"],
};

/**
 * The rows for one language of one source. A row keyed by a generator applies only when the detected
 * generator runs that runtime. With no generator detected (a hand-written SDK, or PR 2's fingerprint not
 * merged yet) runtime rows never apply: a hand-written SDK's own `self._get(path)` would otherwise bind to
 * the Stainless row and read a phantom route (jikanpy: GET /anime for a call that sends /anime/{id}/...).
 */
export function sinkRowsOf(language: LanguageId, generator: GeneratorInfo | undefined, sinks: readonly SinkRow[] = SINKS): SinkRow[] {
  const rows = sinkRowsFor(language, sinks);
  if (!generator || generator.name === "unknown") return rows.filter((row) => row.generator === undefined);
  const runtimes = SAME_RUNTIME[generator.name] ?? [generator.name];
  return rows.filter((row) => row.generator === undefined || runtimes.includes(row.generator));
}
