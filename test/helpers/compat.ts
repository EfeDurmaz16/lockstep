// Retiring (design-pr7 7.3). The old names over test/helpers/kit-gen.ts, kept only for the importers the
// compat-port stage was not allowed to edit: test/helpers/native-kit.ts, test/helpers/wirekit-harbor.ts,
// test/keyword-ablation.ts, bench/test/pr6-single-files.test.ts, six files under bench/test/lab, and
// bench/lab/compat.ts. Their port and the deletion of this file are one patch for the integration step
// (scratch-pr7/compat-port/finish.patch). Import kit-gen.ts, never this file.
import type { ApiIR } from "../../src/ir.js";
import { specView, type SpecViewOptions } from "./kit-gen.js";

export { viewKit as generateSurfaces, type TestKitOptions as GenerateOptions } from "./kit-gen.js";

/** specView with the overlay as its third argument, the one extra argument those importers pass. */
export function parseOpenApi(source: string, text: string, overlay?: SpecViewOptions["overlay"]): ApiIR {
  return specView(source, text, overlay ? { overlay } : {});
}
