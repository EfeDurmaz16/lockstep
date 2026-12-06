/**
 * The http column: PR 5's control sends the expected request for the example's values (expectedRequest, from the
 * spec alone), so the column every surface is compared with is built by no emitter. The control speaks to a
 * ProxySession; here that session is the job's recording server with the example's script, nothing in between.
 */
import { controlSubject } from "../../subjects/control.js";
import type { Subject } from "../../subjects/types.js";
import type { RuntimeContext } from "../../runtime/context.js";
import type { ProxySession } from "../../targets/types.js";
import type { ParityCase } from "../evidence.js";
import { message, withBasePath, type Driver, type DriverContext, type DriverResult } from "./driver.js";

export const HTTP_SUBJECT = "parity-http";

function sessionOn(context: DriverContext): ProxySession {
  const server = withBasePath(context.server, context.kit.basePath);
  let open: string | undefined;
  return {
    baseUrl: server.url,
    subject: HTTP_SUBJECT,
    begin(callId, script) {
      if (script) server.load(script);
      server.openWindow(callId);
      open = callId;
    },
    async end() {
      const callId = open ?? "";
      open = undefined;
      return (await server.closeWindow()).map((exchange) => ({ exchange, subject: HTTP_SUBJECT, callId, admitted: true }));
    },
    refusals: () => [],
    close: async () => undefined,
  };
}

export function httpDriver(context: DriverContext, runtime: RuntimeContext): Driver & { readonly subject: Subject } {
  const subject = controlSubject({ contract: context.kit.contract, session: sessionOn(context), runtime, scratch: context.scratch, goCacheDir: context.goCacheDir, credential: context.credential });
  return {
    surface: "http",
    subject,
    async run(callId: string, example: ParityCase): Promise<DriverResult> {
      try {
        const result = await subject.invoke({ callId, operationKey: example.operation.key, input: example.input, mode: "call", script: example.script });
        if (result.kind === "not-provable") return { kind: "refused", detail: `${result.reason}: ${result.detail}` };
        return { kind: "ran", outcome: result.outcome, wire: result.records.map((record) => record.exchange), ms: result.ms };
      } catch (error) {
        return { kind: "error", detail: message(error) };
      }
    },
    close: () => subject.close(),
  };
}
