// Criteria of the docs area (bench/data/rubrics/docs.json). Each criterion file exports one or more
// criteria built with defineCriterion; add them to this array. See bench/AUTHORING.md.
import type { Criterion } from "../../core/criterion.js";
import { changelogCriteria } from "./changelog.js";
import { pageCriteria } from "./pages.js";
import { sdkCriteria } from "./sdk.js";
import { webhookCriteria } from "./webhooks.js";

export const criteria: Criterion[] = [...sdkCriteria, ...pageCriteria, ...webhookCriteria, ...changelogCriteria];
