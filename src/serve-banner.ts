/**
 * The `lockstep serve` banner. It used to print "token env LOCKSTEP_TOKEN=LOCKSTEP_TOKEN",
 * which reads as an assignment and hides that the value is the literal token the
 * reference server accepts (cold-start.md B6). The banner now says how to send it.
 */
import type { ApiIR } from "./ir.js";
import { kitEnvNames } from "./client/identity.js";

export function serveAuthLine(ir: Pick<ApiIR, "auth" | "authScheme">, token: string): string {
  const auth = ir.authScheme ?? { kind: ir.auth };
  if (auth.kind === "none") return "auth: none";
  if (auth.kind === "apiKey" && auth.name && auth.in === "query") return `auth: add ?${auth.name}=${token} to each request`;
  if (auth.kind === "apiKey" && auth.name && auth.in === "cookie") return `auth: send cookie ${auth.name}=${token}`;
  if (auth.kind === "apiKey" && auth.name) return `auth: send header "${auth.name}: ${token}"`;
  if (auth.kind === "basic") return `auth: send basic auth with user "${token}" and an empty password`;
  return `auth: send header "Authorization: Bearer ${token}"`;
}

export function formatServeBanner(ir: Pick<ApiIR, "name" | "auth" | "authScheme">, url: string, token: string): string {
  const open = (ir.authScheme?.kind ?? ir.auth) === "none";
  return [
    `${ir.name} reference server ${url}`,
    serveAuthLine(ir, token),
    // The kit's one credential name (src/client/identity.ts), the one its SDK, CLI and MCP server read.
    ...(open ? [] : [`The generated SDK, CLI, and MCP read this token from ${kitEnvNames(ir.name).credentialEnv}: export ${kitEnvNames(ir.name).credentialEnv}=${token}`]),
    "Ctrl-C to stop.",
  ].join("\n") + "\n";
}
