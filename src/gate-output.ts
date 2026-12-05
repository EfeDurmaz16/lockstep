/**
 * Gate output, not emitted text: a toolchain that ran in a scratch copy of a kit folder names the copy's paths in
 * its messages. The user reads them against the written kit, so the copy's path is renamed to the kit's. This is the
 * only rewrite a gate does, and it touches the toolchain's stdout and stderr, never a file Lockstep emits (the
 * no-text-patching rule for src/emit and src/codegen is about rendered kit text).
 */
export function renameScratchPaths(output: string, scratchPaths: readonly string[], kit: string): string {
  let out = output;
  for (const path of scratchPaths) out = out.replaceAll(path, kit);
  return out;
}
