import { clientConfigOf } from "../client/plan.js";
import { formatServeBanner } from "../serve-banner.js";
import { startReferenceServer } from "../serve.js";
import { arg } from "./flags.js";
import type { CommandContext } from "./registry.js";
import { loadProjectApi, projectOf } from "./shared.js";

export async function run({ argv }: CommandContext): Promise<void> {
  const ir = loadProjectApi(argv);
  const portRaw = arg("--port", argv);
  const server = await startReferenceServer(ir, portRaw ? Number(portRaw) : 0);
  const config = clientConfigOf(projectOf(argv));
  process.stdout.write(formatServeBanner(ir, server.url, server.token, config.identity, config.auth));
  await new Promise(() => {
    /* run until SIGINT */
  });
}
