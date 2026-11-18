import { lockstepVersion } from "./registry.js";

export async function run(): Promise<number> {
  process.stdout.write(`lockstep ${lockstepVersion()}\n`);
  return 0;
}
