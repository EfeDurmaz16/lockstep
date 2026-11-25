// Frozen v1 parser at 6f9db3e6 (design-pr3 4.9). Test only; deleted by PR 10 with toLegacyIr.
// The files beside this one are exact copies of their src namesakes; only the imports of
// src/ir.ts and src/example-synth.ts were rewritten to point back at src.
export { parseOpenApi as parseV1, type ParseOptions as ParseOptionsV1 } from "./parse.js";
export { specConstraintsFromDoc as specConstraintsV1, type SpecConstraints as SpecConstraintsV1 } from "./spec-constraints.js";
export { exampleHintsFromText as exampleHintsV1 } from "./example-hints.js";
