// Criteria of the go-sdk area (bench/data/rubrics/go-sdk.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
// One file per rubric section; support.ts, goscan.ts and goprobe.ts are the shared Go tooling.
import type { Criterion } from "../../core/criterion.js";
import { criteria as agent } from "./agent.js";
import { criteria as auth } from "./auth.js";
import { criteria as config } from "./config.js";
import { criteria as docs } from "./docs.js";
import { criteria as errors } from "./errors.js";
import { criteria as naming } from "./naming.js";
import { criteria as pagination } from "./pagination.js";
import { criteria as retries } from "./retries.js";
import { criteria as streaming } from "./streaming.js";
import { criteria as telemetry } from "./telemetry.js";
import { criteria as testing } from "./testing.js";
import { criteria as types } from "./types.js";
import { criteria as versioning } from "./versioning.js";
import { w1 } from "./w1.js";

export const criteria: Criterion[] = [...naming, ...errors, ...pagination, ...retries, ...auth, ...streaming, ...types, ...config, ...telemetry, ...testing, ...docs, ...versioning, ...agent, w1];
