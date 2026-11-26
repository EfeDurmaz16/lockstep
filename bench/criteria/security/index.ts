// Criteria of the security area (bench/data/rubrics/security.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { sec10 } from "./canary-outputs.js";
import { sec09 } from "./credentials.js";
import { sec03 } from "./foreign-env.js";
import { sec11 } from "./install-scripts.js";
import { sec01 } from "./live-writes.js";
import { sec02 } from "./mcp-module.js";
import { sec05 } from "./private-urls.js";
import { sec13 } from "./published-credential.js";
import { sec04 } from "./redirect.js";
import { sec08 } from "./supply.js";
import { sec07 } from "./tokens.js";
import { sec12 } from "./webhooks.js";
import { sec06 } from "../ci-github/hygiene.js";

export const criteria: Criterion[] = [sec01, sec02, sec03, sec04, sec05, sec06, sec07, sec08, sec09, sec10, sec11, sec12, sec13];
