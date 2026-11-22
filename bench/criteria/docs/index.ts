// Criteria of the docs area (bench/data/rubrics/docs.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { agentCriteria } from "./agents.js";
import { changelogCriteria } from "./changelog.js";
import { cliCriteria } from "./cli.js";
import { configCriteria } from "./config.js";
import { errorCriteria } from "./errors.js";
import { fileCriteria } from "./files.js";
import { namingCriteria } from "./naming.js";
import { pageCriteria } from "./pages.js";
import { readmeCriteria } from "./readme.js";
import { sdkCriteria } from "./sdk.js";
import { streamingCriteria } from "./streaming.js";
import { telemetryCriteria } from "./telemetry.js";
import { testingCriteria } from "./testing.js";
import { typeCriteria } from "./types.js";
import { versioningCriteria } from "./versioning.js";
import { webhookCriteria } from "./webhooks.js";

export const criteria: Criterion[] = [...sdkCriteria, ...pageCriteria, ...webhookCriteria, ...changelogCriteria, ...configCriteria, ...errorCriteria, ...typeCriteria, ...telemetryCriteria, ...readmeCriteria, ...agentCriteria, ...cliCriteria, ...namingCriteria, ...testingCriteria, ...versioningCriteria, ...streamingCriteria, ...fileCriteria];
