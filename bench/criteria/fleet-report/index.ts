// Criteria of the fleet-report area (bench/data/rubrics/fleet-report.json). See bench/AUTHORING.md.
// All thirteen rows are in fleet.ts: a local fleet of hand-written SDKs can fail a row; the labeled
// org fleets (B3) are needed to pass the rows that name them.
import type { Criterion } from "../../core/criterion.js";
import { fr01, fr02, fr03, fr04, fr05, fr06, fr07, fr08, fr09, fr10, fr11, fr12, fr13 } from "./fleet.js";
import { fr14, fr15, fr16, fr17, fr18 } from "./reader.js";

export const criteria: Criterion[] = [fr01, fr02, fr03, fr04, fr05, fr06, fr07, fr08, fr09, fr10, fr11, fr12, fr13];
criteria.push(fr14, fr15, fr16, fr17, fr18);
