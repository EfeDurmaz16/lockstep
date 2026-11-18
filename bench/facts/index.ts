// Every registered fact. B4 adds base-url-env, user-agent, package-version, release-bump,
// operation-set and kit-compiles here, one import and one array entry each.
import type { Fact } from "../core/fact.js";
import { credentialEnv } from "./credential-env.js";

export const FACTS: readonly Fact[] = [credentialEnv];
