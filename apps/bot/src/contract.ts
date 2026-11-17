// The one input the App sends to a customer workflow. A workflow_dispatch call
// fails with 422 when it names an input the workflow does not declare, so the
// contract is a single declared input holding a versioned JSON document. The
// customer's workflow declares `lockstep_event` once and reads fields with
// `fromJSON(inputs.lockstep_event)`.
//
// Every string in it is either produced by the App (dispatch id, trigger), a
// commit SHA, a repository name, or a branch, path, or tag name that passed a
// conservative pattern in route.ts. Workflows must still treat it as data:
// pass it through `env:` and never splice `${{ }}` into a `run:` script.

import type { RepoRole } from "./config.js";

export const DISPATCH_INPUT = "lockstep_event";

export type Trigger = "spec_push" | "spec_pull_request" | "sdk_release" | "schedule";

export type DispatchEventV1 = {
  v: 1;
  trigger: Trigger;
  dispatch_id: string;
  delivery_id: string | null;
  spec: { repo: string; sha: string | null; ref: string | null; paths: string[] };
  pull_request: { number: number; head_sha: string; base_sha: string; base_ref: string; from_fork: boolean } | null;
  release: { repo: string; tag: string; id: number; prerelease: boolean } | null;
  target: { repo: string; role: RepoRole; workflow: string };
};

export function encodeDispatchInputs(event: DispatchEventV1): Record<string, string> {
  return { [DISPATCH_INPUT]: JSON.stringify(event) };
}
