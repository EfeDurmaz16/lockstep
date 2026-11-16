import { formatToolchain, probeReleaseToolchain } from "../../src/toolchain.js";

/** Global setup for the release suite. It runs before any release test and
 * stops the suite with one message when the pinned toolchain is absent, so a
 * Node 22 machine sees what to install instead of a page of red proofs. */
export default function setup(): void {
  const report = probeReleaseToolchain();
  if (report.ok) return;
  throw new Error(
    `${formatToolchain(report, "The release suite needs the pinned release toolchain:")}`
      + "pnpm test runs the default suite, which needs none of this.",
  );
}
