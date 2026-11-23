// The Polar token the lab instruments send: LOCKSTEP_TOKEN, else POLAR_ACCESS_TOKEN. bench/cli.ts
// loads .env before any lab command runs. Moved here from src/env.ts: only lab files use it, and
// the lockstep CLI no longer copies POLAR_ACCESS_TOKEN into LOCKSTEP_TOKEN.
export function polarToken(): string | undefined {
  return process.env.LOCKSTEP_TOKEN || process.env.POLAR_ACCESS_TOKEN;
}
