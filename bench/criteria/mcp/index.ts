// Criteria of the mcp area (bench/data/rubrics/mcp.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { describeCriteria } from "./describe.js";
import { errorCriteria } from "./errors.js";
import { namingCriteria } from "./naming.js";
import { pagingCriteria } from "./paging.js";
import { retryCriteria } from "./retries.js";
import { safetyCriteria } from "./safety.js";
import { versioningCriteria } from "./versioning.js";
import { shapeCriteria } from "./shape.js";
import { typeCriteria } from "./types.js";
import { longCriteria } from "./long.js";
import { configCriteria } from "./config.js";
import { telemetryCriteria } from "./telemetry.js";
import { testingCriteria } from "./testing.js";

export const criteria: Criterion[] = [...shapeCriteria, ...namingCriteria, ...describeCriteria, ...typeCriteria, ...errorCriteria, ...pagingCriteria, ...retryCriteria, ...safetyCriteria, ...versioningCriteria, ...longCriteria, ...configCriteria, ...telemetryCriteria, ...testingCriteria];
