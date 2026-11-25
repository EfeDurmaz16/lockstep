// Host detection with no Node built-in: every read goes through globalThis, so the same file runs in
// Node, Deno, Bun, edge workers and browsers. Stage C.1 sends the result as platform headers.

/** One environment variable, or undefined where the host has no process environment. An empty value counts as unset. */
export function envValue(name: string): string | undefined {
  const runtime = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return runtime?.env?.[name] || undefined;
}

export type RuntimeName = "node" | "deno" | "bun" | "edge" | "browser" | "unknown";

export interface PlatformInfo {
  readonly runtime: RuntimeName;
  readonly runtimeVersion: string;
  readonly os: string;
  readonly arch: string;
}

type Scope = {
  Deno?: { version?: { deno?: string }; build?: { os?: string; arch?: string } };
  Bun?: { version?: string };
  EdgeRuntime?: unknown;
  process?: { versions?: Record<string, string | undefined>; platform?: string; arch?: string };
  navigator?: { userAgent?: string; platform?: string };
  document?: unknown;
};

const OS_NAMES: Record<string, string> = { darwin: "macos", macos: "macos", linux: "linux", win32: "windows", windows: "windows", freebsd: "freebsd", openbsd: "openbsd", android: "android", ios: "ios" };
const ARCH_NAMES: Record<string, string> = { x64: "x64", x86_64: "x64", amd64: "x64", arm64: "arm64", aarch64: "arm64", arm: "arm", ia32: "x32", x86: "x32" };

function normalize(table: Record<string, string>, value: string | undefined): string {
  if (!value) return "unknown";
  const key = value.toLowerCase();
  return table[key] ?? `other:${key}`;
}

/** Which JavaScript host this is. Pure: pass a scope object to test it; the default is globalThis. */
export function detectPlatform(scope: unknown = globalThis): PlatformInfo {
  const host = (scope ?? {}) as Scope;
  if (host.Deno?.version?.deno) {
    return { runtime: "deno", runtimeVersion: host.Deno.version.deno, os: normalize(OS_NAMES, host.Deno.build?.os), arch: normalize(ARCH_NAMES, host.Deno.build?.arch) };
  }
  if (typeof host.Bun?.version === "string") {
    return { runtime: "bun", runtimeVersion: host.Bun.version, os: normalize(OS_NAMES, host.process?.platform), arch: normalize(ARCH_NAMES, host.process?.arch) };
  }
  if (typeof host.EdgeRuntime === "string") return { runtime: "edge", runtimeVersion: host.EdgeRuntime, os: "unknown", arch: "unknown" };
  const node = host.process?.versions?.node;
  if (node) return { runtime: "node", runtimeVersion: node, os: normalize(OS_NAMES, host.process?.platform), arch: normalize(ARCH_NAMES, host.process?.arch) };
  const agent = host.navigator?.userAgent;
  if (agent === "Cloudflare-Workers") return { runtime: "edge", runtimeVersion: "unknown", os: "unknown", arch: "unknown" };
  if (agent && host.document !== undefined) return { runtime: "browser", runtimeVersion: "unknown", os: "unknown", arch: "unknown" };
  return { runtime: "unknown", runtimeVersion: "unknown", os: "unknown", arch: "unknown" };
}
