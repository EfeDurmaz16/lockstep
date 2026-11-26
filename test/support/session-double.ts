// Test double for the subject tests. Test only: nothing under src imports this file.
//
// sessionDouble is a ProxySession on a real startRecordingServer (a real socket, no mocked HTTP):
// begin opens a window and loads the script, end closes the window and wraps what the call caused
// as EvidenceRecord. It admits everything and has no target behind it; the real proxy
// (src/targets/proxy.ts) comes from another stage.
import type { EvidenceRecord, ProxySession, SubjectId } from "../../src/targets/types.js";
import type { Script } from "../../src/wirekit/script.js";
import { startRecordingServer, type RecordingServer } from "../../src/wirekit/server.js";

export interface SessionDouble extends ProxySession {
  /** The recording server behind the session, for a test that reads the raw exchanges. */
  readonly server: RecordingServer;
  /** Every record this session returned from end(), in order. */
  records(): EvidenceRecord[];
}

const NO_SCRIPT: Script = { steps: [] };

export async function sessionDouble(subject: SubjectId, options: { basePath?: string } = {}): Promise<SessionDouble> {
  const server = await startRecordingServer();
  const all: EvidenceRecord[] = [];
  let open: string | undefined;
  return {
    baseUrl: `${server.url}${options.basePath ?? ""}`,
    subject,
    server,
    begin(callId, script) {
      if (open !== undefined) throw new Error(`session ${subject}: begin(${callId}) while ${open} is open`);
      server.load(script ?? NO_SCRIPT);
      server.openWindow(callId);
      open = callId;
    },
    async end() {
      if (open === undefined) throw new Error(`session ${subject}: end() with no open call`);
      const callId = open;
      const exchanges = await server.closeWindow({ maxWaitMs: 5_000 });
      open = undefined;
      const records = exchanges.map((exchange): EvidenceRecord => ({ exchange, subject, callId, admitted: true }));
      all.push(...records);
      return records;
    },
    refusals: () => [],
    records: () => [...all],
    close: () => server.close(),
  };
}
