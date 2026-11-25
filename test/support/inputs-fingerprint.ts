import { CanonicalHasher } from "../../src/graph/hash.js";
import type { GenerationInputs } from "../../src/kit/inputs.js";
import { contentDigest, type Digest } from "../../src/source/document.js";

/**
 * Canonical JSON of the inputs without the spec text: test/kit-inputs.test.ts
 * holds the six call paths (generate, polish, upgrade, verify, pr-check, the
 * publish proof) to one value for one kit. Test only: the design had verify
 * record it to say which input differs, and nothing records it yet, so it
 * lives here rather than as an unused export in src/kit/inputs.ts.
 *
 * Texts count by digest. Where files sit on this machine (the spec path, the
 * project file path, the output folder) does not count; of the project only
 * what reaches the graph and is not already in the client config or the
 * options does (the overlay, the webhook signature, the GraphQL name).
 * Migration notes are derived, not inputs.
 */
export function inputsFingerprint(inputs: GenerationInputs): Digest {
  const project = inputs.project;
  return new CanonicalHasher().update({
    spec: inputs.spec.digest,
    previousSpec: inputs.previousSpec ? contentDigest(inputs.previousSpec.text) : null,
    project: project ? { overlay: project.overlay ?? null, webhookSignature: project.webhookSignature ?? null, name: project.name ?? null } : null,
    client: inputs.client,
    lock: inputs.lock ?? null,
    release: inputs.release,
    pins: inputs.pins,
    options: inputs.options,
    generator: inputs.generator,
  }).digest();
}
