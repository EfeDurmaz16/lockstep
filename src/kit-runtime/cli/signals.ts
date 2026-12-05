/**
 * Signals and a closed pipe (design-pr7 4.6, 5.6 Exit codes): Ctrl+C cancels the one deadline of the command as
 * "interrupted" and the command exits 130; SIGTERM exits 143; a second Ctrl+C exits at once. A closed stdout (a pager
 * that quit, `| head`) ends the command quietly.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { Deadline } from "../core/deadline.js";
import { EXIT } from "./help.js";

export interface SignalState { readonly code: number | undefined; dispose(): void }

/** Installs the handlers for one command; `dispose` removes them. */
export function trapSignals(deadline: Deadline, proc: Pick<NodeJS.Process, "on" | "off" | "exit">, stdout: NodeJS.WritableStream): SignalState {
  let code: number | undefined;
  const onInt = (): void => {
    if (code !== undefined) proc.exit(EXIT.interrupted);
    code = EXIT.interrupted;
    deadline.cancel("interrupted");
  };
  const onTerm = (): void => {
    code = EXIT.terminated;
    deadline.cancel("interrupted");
  };
  const onPipe = (error: NodeJS.ErrnoException): void => {
    if (error.code === "EPIPE") proc.exit(code ?? EXIT.ok);
  };
  proc.on("SIGINT", onInt);
  proc.on("SIGTERM", onTerm);
  stdout.on("error", onPipe);
  return {
    get code() {
      return code;
    },
    dispose() {
      proc.off("SIGINT", onInt);
      proc.off("SIGTERM", onTerm);
      stdout.off("error", onPipe);
    },
  };
}
