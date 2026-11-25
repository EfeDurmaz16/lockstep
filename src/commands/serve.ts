import { clientConfigOf } from "../client/plan.js";
import { formatServeBanner } from "../serve-banner.js";
import { startReferenceServer, type ServeHandle } from "../serve.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, projectOf } from "./shared.js";

/**
 * Starts the reference server (the stand-in, src/serve.ts) for the project's spec and prints the
 * banner. Undefined, with the reason on stderr, when the spec has no stand-in (GraphQL SDL, or a
 * document with no operation).
 */
export async function serve(argv: string[]): Promise<ServeHandle | undefined> {
  const ir = loadProjectApi(argv);
  const portRaw = arg("--port", argv);
  let server: ServeHandle;
  try {
    server = await startReferenceServer(ir, portRaw ? Number(portRaw) : 0);
  } catch (error) {
    process.stderr.write(`lockstep serve: ${error instanceof Error ? error.message : String(error)}\nThe reference server answers from an OpenAPI or Swagger 2 document.\n`);
    return undefined;
  }
  const config = clientConfigOf(projectOf(argv));
  process.stdout.write(formatServeBanner(ir, server.url, server.token, config.identity, config.auth));
  return server;
}

export async function run({ argv }: CommandContext): Promise<number | void> {
  if (!(await serve(argv))) return 2;
  await new Promise(() => {
    /* run until SIGINT */
  });
}
