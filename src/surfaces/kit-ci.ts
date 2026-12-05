/**
 * The kit CI jobs for the agent surfaces (design-pr7 4.10, stage m2). Each job packs the kit, installs the tarball
 * in a clean directory and runs what the kit's documents print, so a README line that does not start the server
 * fails the kit's own CI:
 * - cliTestJob: the CLI bin from the installed tarball answers --help;
 * - mcpJob: the printed start command answers tools/list through the MCP Inspector, and the server's --conformance
 *   mode passes the official conformance suite. Both tools run at pinned versions.
 *
 * src/ci-workflow.ts adds the jobs to ci/lockstep.yml only when the CLI or MCP renderer in effect is a contract
 * renderer, so a legacy kit's workflow keeps its bytes. The registry command runs with npm offline in the clean
 * directory: it can only start the tarball just installed, never a package of the same name from the registry.
 */
import type { KitIdentity } from "../client/model.js";
import type { JobSpec, StepSpec } from "../ci-workflow.js";
import type { InstallPlan } from "./mcp/install.js";

export interface KitCiPins {
  /** @modelcontextprotocol/conformance on npm. */
  readonly conformance: string;
  /** @modelcontextprotocol/inspector on npm. */
  readonly inspector: string;
  /** The MCP spec revisions the suite checks. */
  readonly requirements: readonly string[];
}

/**
 * The versions the kit CI runs. The conformance version and revisions are bench/data/gates/pr7.json's pins (the
 * gate builds the suite from its commit; the kit installs the npm release of the same version).
 */
export const KIT_CI_PINS: KitCiPins = Object.freeze({
  conformance: "0.2.0-alpha.12",
  inspector: "2.18.0",
  requirements: Object.freeze(["2025-11-25", "2026-07-28"]),
});

/** The pinned actions and Node version the caller's workflow already uses (src/ci-workflow.ts ACTION_PINS). */
export interface KitCiActions {
  readonly checkout: string;
  readonly setupNode: string;
  readonly nodeVersion: string;
}

type CiIdentity = Pick<KitIdentity, "bins" | "packages" | "credentialEnv" | "baseUrlEnv" | "extraCredentialEnv">;

const NOT_SCHEDULED = "github.event_name != 'schedule'";
/** A port nothing listens on: the server never reaches a real API from CI. */
const UNREACHABLE_API = "http://127.0.0.1:9";
const CONFORMANCE_PORT = 18765;
const SAFE_BIN = /^[a-z0-9][a-z0-9._-]*$/;
const SAFE_PACKAGE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SAFE_VERSION = /^[0-9A-Za-z.+-]+$/;
const SAFE_REVISION = /^\d{4}-\d{2}-\d{2}$/;

/** Reads every checks.json under conformance/<revision> for each revision argument; exits 1 on a FAILURE or a revision with no checks. */
const CHECKS_VERDICT = [
  "const fs=require(\"fs\"),p=require(\"path\");let failed=false;",
  "for(const r of process.argv.slice(1)){const files=[];const walk=(d)=>{if(!fs.existsSync(d))return;for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())walk(f);else if(e.name===\"checks.json\")files.push(f)}};walk(p.join(\"conformance\",r));",
  "const checks=files.flatMap((f)=>JSON.parse(fs.readFileSync(f,\"utf8\")));const bad=checks.filter((c)=>c.status===\"FAILURE\");",
  "for(const c of bad)console.log(r+\" FAILURE \"+(c.id||c.name||JSON.stringify(c)));console.log(r+\": \"+checks.length+\" checks, \"+bad.length+\" failures\");",
  "if(!checks.length||bad.length)failed=true}if(failed)process.exit(1)",
].join("");

function checked(value: string, pattern: RegExp, what: string): string {
  if (!pattern.test(value)) throw new Error(`kit CI: ${what} ${JSON.stringify(value)} is not safe in a shell line`);
  return value;
}

function setupSteps(actions: KitCiActions): StepSpec[] {
  return [
    { uses: actions.checkout, with: { "persist-credentials": "false" } },
    { uses: actions.setupNode, with: { "node-version": actions.nodeVersion, "package-manager-cache": "false" } },
  ];
}

/** Builds the kit, packs it and installs the tarball into $RUNNER_TEMP/kit-clean, a folder with no other package. */
function packStep(): StepSpec {
  return {
    name: "Pack the kit and install the tarball in a clean folder",
    run: [
      "npm install --no-audit --no-fund",
      "npm run build",
      'mkdir -p "$RUNNER_TEMP/kit-pack" "$RUNNER_TEMP/kit-clean"',
      'npm pack --ignore-scripts --pack-destination "$RUNNER_TEMP/kit-pack"',
      'cd "$RUNNER_TEMP/kit-clean"',
      "npm init -y > /dev/null",
      'npm install --no-audit --no-fund "$RUNNER_TEMP"/kit-pack/*.tgz',
    ].join("\n"),
  };
}

/** The CLI bin from the installed tarball answers --help. */
export function cliTestJob(identity: Pick<KitIdentity, "bins">, actions: KitCiActions): JobSpec {
  const cli = checked(identity.bins.cli, SAFE_BIN, "CLI bin");
  return {
    id: "cli",
    name: "CLI from the packed kit",
    if: NOT_SCHEDULED,
    needs: ["verify"],
    timeoutMinutes: 20,
    permissions: { contents: "read" },
    steps: [
      ...setupSteps(actions),
      packStep(),
      {
        name: `Run ${cli} --help from the tarball`,
        env: { NO_COLOR: "1" },
        run: ['cd "$RUNNER_TEMP/kit-clean"', `./node_modules/.bin/${cli} --help > help.txt`, "test -s help.txt", "head -n 20 help.txt"].join("\n"),
      },
    ],
  };
}

/**
 * The printed MCP start command answers tools/list, from the tarball and, for a kit with no registry name, from
 * the kit folder the way the README says; then the conformance suite runs against the server's --conformance mode.
 */
export function mcpJob(identity: CiIdentity, plan: InstallPlan, pins: KitCiPins, actions: KitCiActions): JobSpec {
  const mcp = checked(identity.bins.mcp, SAFE_BIN, "MCP bin");
  const inspector = `@modelcontextprotocol/inspector@${checked(pins.inspector, SAFE_VERSION, "inspector version")}`;
  const conformance = `@modelcontextprotocol/conformance@${checked(pins.conformance, SAFE_VERSION, "conformance version")}`;
  const revisions = pins.requirements.map((revision) => checked(revision, SAFE_REVISION, "requirements revision"));
  const credentials = [identity.credentialEnv, ...Object.values(identity.extraCredentialEnv)];
  const serverEnv = [...credentials.map((name) => `${name}=ci-placeholder`), `${identity.baseUrlEnv}=${UNREACHABLE_API}`];
  const envFlags = serverEnv.map((pair) => `-e ${pair}`).join(" ");
  const toolsList = (argv: string) => [
    `npx -y ${inspector} --cli ${envFlags} --method tools/list -- ${argv} > tools.json`,
    "node -e 'const r=JSON.parse(require(\"fs\").readFileSync(\"tools.json\",\"utf8\")); const t=Array.isArray(r)?r:r.tools; if(!Array.isArray(t)||!t.length) throw new Error(\"tools/list returned no tools\"); console.log(t.length+\" tools\")'",
  ];
  const published = plan.publishable && plan.command.length > 0;
  const printed = published
    ? plan.command.map((word, index) => (index === 3 ? checked(word, SAFE_PACKAGE, "npm name") : word)).join(" ")
    : `./node_modules/.bin/${mcp}`;
  const steps: StepSpec[] = [
    ...setupSteps(actions),
    packStep(),
    {
      name: published ? "Run the printed npx command against the installed tarball, offline" : "Run the MCP bin from the installed tarball",
      run: [
        'cd "$RUNNER_TEMP/kit-clean"',
        // Offline npm: npx can start only the package already installed here, never one fetched under the same name.
        ...(published ? toolsList(`env npm_config_offline=true ${printed}`) : toolsList(printed)),
      ].join("\n"),
    },
  ];
  if (!published) {
    steps.push({
      name: "Run the printed from-source command in the kit folder",
      run: toolsList(plan.fromSource.at(-1) ?? `node bin/${mcp}.mjs`).join("\n"),
    });
  }
  steps.push({
    name: `Official conformance suite ${pins.conformance}`,
    run: [
      'cd "$RUNNER_TEMP/kit-clean"',
      `env ${serverEnv.join(" ")} ./node_modules/.bin/${mcp} --transport http --host 127.0.0.1 --port ${CONFORMANCE_PORT} --conformance > server.log 2>&1 &`,
      "server=$!",
      `for attempt in $(seq 1 50); do node -e 'require("net").connect(${CONFORMANCE_PORT}, "127.0.0.1").on("connect", () => process.exit(0)).on("error", () => process.exit(1))' && break; sleep 0.2; done`,
      "status=0",
      ...revisions.map((revision) => `npx -y ${conformance} server --url http://127.0.0.1:${CONFORMANCE_PORT}/mcp --requirements ${revision} --output-dir "conformance/${revision}" || status=1`),
      'kill "$server" || true',
      // The suite's exit status is not the verdict: its checks.json files are. A revision with no checks fails.
      `node -e '${CHECKS_VERDICT}' ${revisions.join(" ")} || { cat server.log; exit 1; }`,
      'if [ "$status" != 0 ]; then echo "the suite exited non-zero; its checks passed"; fi',
    ].join("\n"),
  });
  return {
    id: "mcp",
    name: "MCP server from the packed kit",
    if: NOT_SCHEDULED,
    needs: ["verify"],
    timeoutMinutes: 30,
    permissions: { contents: "read" },
    steps,
  };
}
