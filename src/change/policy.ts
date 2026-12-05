/**
 * The release policy one run decides with (design-pr8 2.6). DEFAULT_POLICY, then the project file's
 * `release:` block (parsed and checked by src/project.ts at load), then the command line flags. Pure.
 */
import type { ProjectConfig } from "../project.js";
import { DEFAULT_POLICY, type ReleasePolicy } from "./model.js";

export function policyOf(project: ProjectConfig | undefined, flags?: { failOn?: ReleasePolicy["failOn"]; mode?: ReleasePolicy["mode"] }): ReleasePolicy {
  const settings = project?.release ?? {};
  const policy: ReleasePolicy = {
    mode: flags?.mode ?? settings.mode ?? DEFAULT_POLICY.mode,
    wireOnlyBreak: settings.wireOnlyBreak ?? DEFAULT_POLICY.wireOnlyBreak,
    behavioral: settings.behavioral ?? DEFAULT_POLICY.behavioral,
    preOneShift: settings.preOneShift ?? DEFAULT_POLICY.preOneShift,
    rules: Object.freeze({ ...DEFAULT_POLICY.rules, ...(settings.rules ?? {}) }),
    failOn: flags?.failOn ?? settings.failOn ?? DEFAULT_POLICY.failOn,
  };
  return Object.freeze(policy);
}
