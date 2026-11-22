/**
 * Exit with a code once everything already written to stdout and stderr has left the process.
 *
 * On a pipe (macOS, and any time the reader is slower than the writer) process.stdout is
 * asynchronous: process.exit() right after a write drops whatever did not fit in the 64 KiB pipe
 * buffer, so `lockstep diff --json | jq` read a cut verdict. A zero-length write queues behind the
 * earlier ones and calls back only after they were handed to the kernel. The exit itself stays
 * forced, so a command that leaves a server or timer open still ends here.
 */
export async function exitAfterOutput(code: number): Promise<never> {
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((resolve) => {
    if (stream.destroyed || !stream.writable) return resolve();
    stream.write("", () => resolve());
  })));
  process.exit(code);
}
