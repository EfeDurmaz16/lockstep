/**
 * Asking a person before a call that moves money or deletes (design-pr7 4.6, decision D3). The CLI never decides
 * consent: the core's gate() does, from what the person gave. This file only asks, when a person can be asked: stdin
 * and stdout are terminals, no agent is detected and --no-input is not set. Otherwise the gate's refusal stands, the
 * command exits 2 and nothing is sent.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { createInterface } from "node:readline/promises";
import type { ApprovalRequest } from "../core/safety.js";
import { untrusted } from "../core/sanitize.js";

export interface PromptIo { stdin: NodeJS.ReadableStream & { isTTY?: boolean }; stderr: NodeJS.WritableStream & { isTTY?: boolean }; stdoutIsTty: boolean }

/** True when a person can answer a question on this terminal. */
export function canPrompt(io: PromptIo, options: { agent?: string; noInput: boolean }): boolean {
  return Boolean(io.stdin.isTTY) && io.stdoutIsTty && options.agent === undefined && !options.noInput;
}

/** One line typed by the person; "" on end of input; undefined when the person pressed Ctrl-C. */
async function ask(io: PromptIo, question: string): Promise<string | undefined> {
  const reader = createInterface({ input: io.stdin, output: io.stderr, terminal: true });
  // The terminal is in raw mode while the question is open, so Ctrl-C reaches readline, not the process.
  const interrupt = new AbortController();
  reader.once("SIGINT", () => interrupt.abort());
  try {
    return (await reader.question(question, { signal: interrupt.signal })).trim();
  } catch {
    return interrupt.signal.aborted ? undefined : "";
  } finally {
    reader.close();
  }
}

/**
 * The person's answer to the gate's request: yes, and the typed text when the request asks for one. Ctrl-C is no,
 * with `interrupted` set so the command exits 130 as an interrupt does everywhere else.
 */
export async function confirmRequest(io: PromptIo, request: ApprovalRequest): Promise<{ yes: boolean; typed?: string; interrupted?: true }> {
  const what = request.class === "money" ? "This moves money" : "This deletes or ends something that cannot be restored";
  io.stderr.write(`${what}: ${untrusted(request.summary, "terminal", { maxChars: 300 })}\n`);
  if (request.expect !== undefined) {
    const typed = await ask(io, `Type ${untrusted(request.expect, "terminal", { maxChars: 80 })} to confirm: `);
    if (typed === undefined) return { yes: false, interrupted: true };
    return { yes: typed === request.expect, typed };
  }
  const answer = await ask(io, "Send it? [y/N] ");
  if (answer === undefined) return { yes: false, interrupted: true };
  return { yes: answer.toLowerCase() === "y" || answer.toLowerCase() === "yes" };
}
