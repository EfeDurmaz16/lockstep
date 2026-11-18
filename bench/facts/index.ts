// Every registered fact. credential.env is B1's worked fact; the rest are B4's (design 1.2).
import type { Fact } from "../core/fact.js";
import { credentialEnv } from "./credential-env.js";
import { kitCompiles } from "./kit-compiles.js";
import { baseUrlEnv, operationSet, userAgent } from "./surfaces.js";
import { packageVersion, releaseBump } from "./versions.js";

export const FACTS: readonly Fact[] = [credentialEnv, baseUrlEnv, userAgent, packageVersion, releaseBump, operationSet, kitCompiles];
