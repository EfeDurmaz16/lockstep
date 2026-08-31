import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, parse, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

export const SUPPORTED_EMULATE_VERSION = "0.10.0";
const SUPPORTED_EMULATE_DIST_SHA256 = "5375e02af7ae06d243650aa8d29eec11467e972bb845999a04681a6f25b68e3e";

export interface EmulatorFixtureEvidence {
  readonly kind: "emulator-fixture";
  readonly package: "emulate";
  readonly version: typeof SUPPORTED_EMULATE_VERSION;
  readonly service: string;
  readonly seedConfigSha256: string;
  readonly packageJsonSha256: string;
  readonly packageEntrySha256: string;
  readonly packageDistSha256: string;
  readonly reset: true;
  readonly bindAddress: "127.0.0.1";
  readonly portPolicy: "loopback-selected-ephemeral";
}

interface PackageMetadata {
  name?: unknown;
  version?: unknown;
}

interface PackageEvidence {
  version: typeof SUPPORTED_EMULATE_VERSION;
  entryUrl: string;
  packageJsonSha256: string;
  packageEntrySha256: string;
  packageDistSha256: string;
}

interface WorkerReady {
  type: "ready";
  url: string;
  bindAddress: string;
}

interface WorkerClosed {
  type: "closed";
}

interface WorkerFailure {
  type: "error";
  message: string;
  code?: string;
}

type WorkerMessage = WorkerReady | WorkerClosed | WorkerFailure;

interface RunningFixture {
  worker: Worker;
  url: string;
  bindAddress: "127.0.0.1";
}

const EMPTY_SEED_CONFIG_JSON = "{}";
const START_ATTEMPTS = 3;
const fixtureSessions = new WeakMap<EmulatorFixtureEvidence, { url: string; service: string; active: boolean }>();

// emulate@0.10.0 does not expose a hostname option and returns before its server
// emits listening. Keep the package in a separate isolate, force its one listen call
// to loopback, and report ready only after the real server is bound.
const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const net = require("node:net");

let emulator;
let observedServer;
let listenReady;
const originalListen = net.Server.prototype.listen;

function failure(error) {
  return {
    type: "error",
    message: error instanceof Error ? error.message : String(error),
    ...(error && typeof error === "object" && typeof error.code === "string" ? { code: error.code } : {}),
  };
}

net.Server.prototype.listen = function (port) {
  if (observedServer) throw new Error("emulate attempted to open more than one server");
  observedServer = this;
  listenReady = new Promise((resolve, reject) => {
    this.once("listening", resolve);
    this.once("error", reject);
  });
  return originalListen.call(this, port, "127.0.0.1");
};

(async () => {
  const mod = await import(workerData.entryUrl);
  if (typeof mod.createEmulator !== "function") throw new Error("emulate has no createEmulator export");
  const baseUrl = "http://127.0.0.1:" + workerData.port;
  emulator = await mod.createEmulator({ service: workerData.service, port: workerData.port, baseUrl, seed: {} });
  if (!observedServer || !listenReady) throw new Error("emulate did not open its HTTP server");
  await listenReady;
  net.Server.prototype.listen = originalListen;
  if (typeof emulator.reset !== "function" || typeof emulator.close !== "function") {
    throw new Error("emulate returned an invalid lifecycle");
  }
  emulator.reset();
  const address = observedServer.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
    throw new Error("emulate did not bind to the required loopback address");
  }
  const url = "http://127.0.0.1:" + address.port;
  parentPort.postMessage({ type: "ready", url, bindAddress: address.address });
  parentPort.on("message", async (message) => {
    if (!message || message.type !== "close") return;
    try {
      await emulator.close();
      parentPort.postMessage({ type: "closed" });
      parentPort.close();
    } catch (error) {
      parentPort.postMessage(failure(error));
    }
  });
})().catch(async (error) => {
  net.Server.prototype.listen = originalListen;
  try {
    if (emulator && typeof emulator.close === "function") await emulator.close();
  } catch {}
  parentPort.postMessage(failure(error));
  parentPort.close();
});
`;

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: unknown }).cause;
  return cause && typeof cause === "object" && typeof (cause as { code?: unknown }).code === "string"
    ? (cause as { code: string }).code
    : undefined;
}

async function selectLoopbackPort(): Promise<number> {
  const probe = createServer();
  return new Promise<number>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close(() => reject(new Error("could not select a loopback port for the emulator fixture")));
        return;
      }
      probe.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

async function locatePackageJson(): Promise<string> {
  const starts = [dirname(fileURLToPath(import.meta.url)), process.cwd()];
  const visited = new Set<string>();
  for (const start of starts) {
    let current = start;
    const root = parse(current).root;
    while (!visited.has(current)) {
      visited.add(current);
      const candidate = join(current, "node_modules", "emulate", "package.json");
      try {
        await readFile(candidate);
        return candidate;
      } catch (error) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      if (current === root) break;
      current = dirname(current);
    }
  }
  throw new Error(
    `--emulate needs the optional emulate@${SUPPORTED_EMULATE_VERSION} peer (github.com/vercel-labs/emulate), which is not installed. ` +
      `Install it, or run an independent oracle and pass check --against <url>.`,
  );
}

async function distTreeSha256(root: string): Promise<string> {
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(path);
      else throw new Error(`emulate dist contains non-regular entry ${path}`);
    }
  };
  await walk(root);
  files.sort();
  const hash = createHash("sha256");
  for (const path of files) {
    const bytes = await readFile(path);
    hash.update(relative(root, path).split(sep).join("/")).update("\0").update(String(bytes.length)).update("\0").update(bytes);
  }
  return hash.digest("hex");
}

/** Validate and hash the peer before any of its code executes. */
async function packageEvidence(): Promise<PackageEvidence> {
  const packagePath = await locatePackageJson();
  const packageBytes = await readFile(packagePath);
  const metadata = JSON.parse(new TextDecoder().decode(packageBytes)) as PackageMetadata;
  if (metadata.name !== "emulate") throw new Error(`resolved "emulate" metadata has unexpected package name ${String(metadata.name)}`);
  if (metadata.version !== SUPPORTED_EMULATE_VERSION) {
    throw new Error(
      `--emulate supports emulate@${SUPPORTED_EMULATE_VERSION}, but emulate@${String(metadata.version)} is installed. ` +
        `Install the supported version or use check --against <url>.`,
    );
  }
  const distPath = join(dirname(packagePath), "dist");
  const entryPath = join(distPath, "api.js");
  const entryBytes = await readFile(entryPath);
  const packageDistSha256 = await distTreeSha256(distPath);
  if (packageDistSha256 !== SUPPORTED_EMULATE_DIST_SHA256) {
    throw new Error(`installed emulate@${SUPPORTED_EMULATE_VERSION} code does not match the supported package bytes`);
  }
  return {
    version: SUPPORTED_EMULATE_VERSION,
    entryUrl: pathToFileURL(entryPath).href,
    packageJsonSha256: sha256(packageBytes),
    packageEntrySha256: sha256(entryBytes),
    packageDistSha256,
  };
}

function workerError(message: WorkerFailure): Error {
  const error = new Error(message.message);
  if (message.code) Object.assign(error, { code: message.code });
  return error;
}

async function startWorker(metadata: PackageEvidence, service: string, port: number): Promise<RunningFixture> {
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    env: {},
    execArgv: [],
    workerData: { entryUrl: metadata.entryUrl, service, port },
  });
  return new Promise<RunningFixture>((resolve, reject) => {
    let ready = false;
    const fail = (error: unknown): void => {
      if (ready) return;
      void worker.terminate();
      reject(error);
    };
    worker.once("error", fail);
    worker.once("exit", (code) => {
      if (!ready) fail(new Error(`emulate worker exited before readiness with code ${code}`));
    });
    worker.on("message", (message: WorkerMessage) => {
      if (ready) return;
      if (message.type === "error") {
        fail(workerError(message));
        return;
      }
      if (message.type !== "ready") return;
      if (message.bindAddress !== "127.0.0.1") {
        fail(new Error(`emulate worker bound unexpected address ${message.bindAddress}`));
        return;
      }
      ready = true;
      resolve({ worker, url: message.url, bindAddress: "127.0.0.1" });
    });
  });
}

async function startFixture(metadata: PackageEvidence, service: string): Promise<RunningFixture> {
  for (let attempt = 1; attempt <= START_ATTEMPTS; attempt += 1) {
    const port = await selectLoopbackPort();
    try {
      return await startWorker(metadata, service, port);
    } catch (error) {
      if (attempt === START_ATTEMPTS || errorCode(error) !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("could not start the emulator fixture");
}

async function closeFixture(fixture: RunningFixture): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    fixture.worker.once("error", (error) => finish(() => reject(error)));
    fixture.worker.once("exit", (code) => finish(() => code === 0 ? resolve() : reject(new Error(`emulate worker exited with code ${code}`))));
    fixture.worker.on("message", (message: WorkerMessage) => {
      if (message.type === "closed") finish(resolve);
      else if (message.type === "error") finish(() => reject(workerError(message)));
    });
    fixture.worker.postMessage({ type: "close" });
  });
}

/** Only evidence minted for the currently active worker can label a target as a fixture. */
export function assertEmulatorFixtureSession(
  url: string,
  service: string,
  evidence: EmulatorFixtureEvidence,
): void {
  const session = fixtureSessions.get(evidence);
  if (!session || !session.active) throw new Error("emulator fixture evidence was not issued by an active Lockstep session");
  if (session.url !== url) throw new Error("emulator fixture evidence does not match the active fixture URL");
  if (session.service !== service || evidence.service !== service) {
    throw new Error("emulator fixture evidence does not match the active service");
  }
}

/**
 * Start one fixed-recipe emulator fixture. The fixture is test input, not an
 * independent statement of live vendor behavior. Generated secrets are never read.
 */
export async function withEmulator<T>(
  service: string,
  fn: (url: string, evidence: EmulatorFixtureEvidence) => Promise<T>,
): Promise<T> {
  const metadata = await packageEvidence();
  const fixture = await startFixture(metadata, service);
  let session: { url: string; service: string; active: boolean } | undefined;
  try {
    const evidence: EmulatorFixtureEvidence = Object.freeze({
      kind: "emulator-fixture",
      package: "emulate",
      version: metadata.version,
      service,
      seedConfigSha256: sha256(EMPTY_SEED_CONFIG_JSON),
      packageJsonSha256: metadata.packageJsonSha256,
      packageEntrySha256: metadata.packageEntrySha256,
      packageDistSha256: metadata.packageDistSha256,
      reset: true,
      bindAddress: fixture.bindAddress,
      portPolicy: "loopback-selected-ephemeral",
    });
    session = { url: fixture.url, service, active: true };
    fixtureSessions.set(evidence, session);
    return await fn(fixture.url, evidence);
  } finally {
    if (session) session.active = false;
    await closeFixture(fixture);
  }
}
