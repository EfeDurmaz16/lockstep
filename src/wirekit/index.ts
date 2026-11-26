/**
 * wirekit: the one scripted recording HTTP server, the one NDJSON worker protocol and
 * the long-lived hosts that load an SDK, a CLI or an MCP server and call it on request.
 */
export { bodyJson, bodyText, header, headers, type Exchange, type WireRequest, type WireResponse } from "./exchange.js";
export { validateScript, type BodySpec, type Fault, type Respond, type Script, type Step, type StepMatch } from "./script.js";
export { RESPONDER_STEP, startRecordingServer, type RecordingServer, type RecordingServerOptions, type Responder } from "./server.js";
export {
  PROTOCOL_VERSION,
  WirekitError,
  decodeReply,
  decodeRequest,
  encodeMessage,
  type ArgSlot,
  type CallArgs,
  type CallControl,
  type CallMode,
  type CallOptions,
  type ClientSpec,
  type HostLanguage,
  type HostReply,
  type HostRequest,
  type KwField,
  type OpBinding,
  type Outcome,
  type ProtocolErrorCode,
  type TypedError,
  type WireCallOptions,
} from "./protocol.js";
export { safeHostEnv, startWorker, type CallExtra, type CallResult, type LoadSpec, type WorkerClient, type WorkerOptions, type WorkerTarget } from "./worker.js";
export { hostFor, type HostOptions, type HostProgram } from "./hosts/index.js";
export { goHostSource, type GoHostOptions } from "./hosts/go.js";
export { PYTHON_HOST_SOURCE } from "./hosts/python.js";
