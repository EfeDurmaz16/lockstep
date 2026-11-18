// Every area's criteria. One import per area; an area adds criteria in its own index.ts.
import type { Criterion } from "../core/criterion.js";
import { criteria as architecture } from "./architecture/index.js";
import { criteria as changeImpact } from "./change-impact/index.js";
import { criteria as checkEngine } from "./check-engine/index.js";
import { criteria as ciGithub } from "./ci-github/index.js";
import { criteria as cli } from "./cli/index.js";
import { criteria as coldStart } from "./cold-start/index.js";
import { criteria as docs } from "./docs/index.js";
import { criteria as driftMatrix } from "./drift-matrix/index.js";
import { criteria as fleetReport } from "./fleet-report/index.js";
import { criteria as goSdk } from "./go-sdk/index.js";
import { criteria as mcp } from "./mcp/index.js";
import { criteria as publishedAudit } from "./published-audit/index.js";
import { criteria as pySdk } from "./py-sdk/index.js";
import { criteria as security } from "./security/index.js";
import { criteria as tsSdk } from "./ts-sdk/index.js";

export const CRITERIA: readonly Criterion[] = [
  ...tsSdk,
  ...pySdk,
  ...goSdk,
  ...cli,
  ...mcp,
  ...docs,
  ...checkEngine,
  ...changeImpact,
  ...publishedAudit,
  ...fleetReport,
  ...driftMatrix,
  ...ciGithub,
  ...coldStart,
  ...security,
  ...architecture,
];
