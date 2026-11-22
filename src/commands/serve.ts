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
  process.stdout.write(formatServeBanner(ir, server.url, server.token, clientConfigOf(projectOf(argv)).identity));
  await new Promise(() => {
    /* run until SIGINT */
  });
}
