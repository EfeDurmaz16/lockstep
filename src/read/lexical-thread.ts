// readLexical in a thread of its own (index.ts lexicalBeside): posts the generator and the answer keys as
// soon as they are known, then the witness, the signals and the producers' outputs.
import { parentPort, workerData } from "node:worker_threads";
import { readLexical, restMessage, type LexicalInput, type LexicalMessage } from "./lexical.js";

const input = (workerData as { lockstepLexical?: LexicalInput } | undefined)?.lockstepLexical;
const port = parentPort;
if (port && input) {
  const post = (message: LexicalMessage): void => port.postMessage(message);
  readLexical(input, (inputs) => post({ type: "inputs", inputs })).then(
    (done) => post(restMessage(done)),
    (error: unknown) => post({ type: "failed", message: error instanceof Error ? error.message : String(error) }),
  );
}
