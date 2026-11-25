// Criteria of the cli area (bench/data/rubrics/cli.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
// One file per rubric section; support.ts runs the real CLI binary against the recording server.
import type { Criterion } from "../../core/criterion.js";
import { criteria as agent } from "./agent.js";
import { criteria as auth } from "./auth.js";
import { criteria as config } from "./config.js";
import { criteria as docs } from "./docs.js";
import { criteria as errors } from "./errors.js";
import { criteria as help } from "./help.js";
import { criteria as input } from "./input.js";
import { criteria as naming } from "./naming.js";
import { criteria as output } from "./output.js";
import { criteria as pagination } from "./pagination.js";
import { criteria as retries } from "./retries.js";
import { criteria as versioning } from "./versioning.js";

export const criteria: Criterion[] = [...naming, ...input, ...help, ...output, ...errors, ...pagination, ...retries, ...auth, ...config, ...agent, ...docs, ...versioning];
