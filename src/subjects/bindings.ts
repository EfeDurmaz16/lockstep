/**
 * How a kit's surface manifest is read against a contract: which binding answers for which
 * operation. Shared by the kit subjects (src/subjects/kit.ts) and the exported tests
 * (src/verdict/export.ts), so both name the same method for an operation.
 */
import type { Contract } from "../contract/types.js";
import { bindingsFor, type SurfaceManifestV2 } from "../surface/manifest.js";
import type { OpBinding } from "../wirekit/protocol.js";
import type { WorkerTarget } from "../wirekit/worker.js";

/** The kit CLI's own flag that confirms a destructive command without a prompt (src/cli-kit/runtime.ts). */
export const CLI_CONFIRM_FLAG = "--yes";

/**
 * The manifest's bindings for one surface, keyed by the contract's operation keys.
 *
 * A kit written for another revision of the spec can name an operation by a method and path the
 * contract no longer has (the route was renamed since). Its binding is then filed under the
 * contract operation with the same operationId, when that operation has no row of its own: the
 * subject is asked for the operation, sends what the kit was built to send, and the request judge
 * names the stale route. Without this the operation would read as "no binding" and a stale kit
 * would pass.
 */
export function kitBindings(manifest: SurfaceManifestV2, target: WorkerTarget, contract: Contract): Record<string, OpBinding> {
  const bindings = bindingsFor(manifest, target);
  for (const [from, to] of renamedKeys(manifest, contract)) {
    if (bindings[from] === undefined) continue;
    bindings[to] = bindings[from];
    delete bindings[from];
  }
  if (target === "cli") {
    // The kit CLI asks a person to confirm a destructive command and refuses when no person is
    // there. As a subject it is told yes: what may reach a live API is decided by the proxy's
    // admission policy, and a command that stops at its own prompt would read as a call the CLI cannot make.
    for (const [key, binding] of Object.entries(bindings)) {
      if (binding.kind === "cli" && !binding.argv.includes(CLI_CONFIRM_FLAG)) bindings[key] = { ...binding, argv: [...binding.argv, CLI_CONFIRM_FLAG] };
    }
  }
  return bindings;
}

/** Manifest key to contract key, for every manifest row the contract knows only by its operationId. */
export function renamedKeys(manifest: SurfaceManifestV2, contract: Contract): Map<string, string> {
  const out = new Map<string, string>();
  const known = new Set<string>(contract.keys());
  const stale = manifest.operations.filter((row) => !known.has(row.key));
  if (stale.length === 0) return out;
  const held = new Set(manifest.operations.map((row) => row.key));
  const byId = new Map<string, string>();
  for (const key of contract.keys()) {
    if (held.has(key)) continue;
    const id = contract.operation(key)?.node.operationId?.value;
    if (id !== undefined && !byId.has(id)) byId.set(id, key);
  }
  for (const row of stale) {
    const key = byId.get(row.operationId);
    if (key !== undefined) out.set(row.key, key);
  }
  return out;
}
