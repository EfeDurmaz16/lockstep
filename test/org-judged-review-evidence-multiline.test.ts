// Review finding R2 (rv-review): the evidence check must find the line that holds the route when a request is not
// written on one line. Generated SDKs write the call on one line and the path two lines down (`req =
// self._build_request(` then `path="/v1/..."`), or keep the path in a variable just above the call (`String endpoint =
// "addresses";`). Before the fix, sources/reader.ts routeLine looked only at fact.site and the via steps, so every such
// finding was hidden as evidence-incomplete even when its kind passed the ledger (pinned SDKs of two generated
// families: 43 of 43 and 19 of 19 candidates). Two more gaps of the same finding: a finding against the other SDKs'
// consensus had a reference side with no file and no line, and a spec shipped inside an SDK folder was opened in the
// folder the run started from, so its side passed only on the adapter's own excerpt.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Evidence } from "../src/findings/index.js";
import { judgeInventory } from "../src/org/judged/run.js";
import { spanLine } from "../src/org/judged/sources/reader.js";
import type { JudgedFinding } from "../src/org/judged/types.js";
import type { OrgInventory, OrgSurface } from "../src/org/types.js";
import { judgedOptions, NO_FACTS_REPORT, testRuntime } from "./fixtures/org-judged/core/harbor.js";

const dir = mkdtempSync(join(tmpdir(), "lockstep-review-multiline-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const CLIENT = `import requests


class Client:
    def __init__(self, base_url="https://api.harbor.test", token=None):
        self.base_url = base_url
        self.session = requests.Session()

    def _request(self, method, path, **kwargs):
        return self.session.request(method, self.base_url + path, **kwargs)
`;

/**
 * The Customers resource every SDK below shares, each request written over several lines. Five operations, so the
 * other SDKs' consensus covers 5 of the 6 shapes one more call makes (PR 4's coverage rule needs 0.8 before a route
 * the consensus lacks is called undocumented).
 */
const CUSTOMERS = `

class Customers:
    def __init__(self, client):
        self._client = client

    def list(self):
        return self._client._request(
            "GET",
            "/v1/customers",
        )

    def retrieve(self, customer_id):
        return self._client._request(
            "GET",
            "/v1/customers/" + customer_id,
        )

    def create(self, email):
        return self._client._request(
            "POST",
            "/v1/customers",
            json={"email": email},
        )

    def update(self, customer_id, email):
        return self._client._request(
            "PATCH",
            "/v1/customers/" + customer_id,
            json={"email": email},
        )

    def remove(self, customer_id):
        return self._client._request(
            "DELETE",
            "/v1/customers/" + customer_id,
        )
`;

const WIPE = `
    def wipe(self, customer_id):
        return self._client._request(
            "DELETE",
            "/v1/customers/" + customer_id + "/wipe",
        )
`;

/** The path in a variable two lines above the call, as a generated Java or Python SDK writes it. */
const NOTES = `
    def notes(self, customer_id):
        path = "/v1/customers/" + customer_id + "/notes"

        return self._client._request("GET", path)
`;

const SPEC = `openapi: 3.0.3
info:
  title: Harbor
  version: 1.0.0
paths:
  /v1/customers:
    get:
      operationId: listCustomers
      responses:
        "200":
          description: ok
  /v1/customers/{customer_id}:
    get:
      operationId: retrieveCustomer
      parameters:
        - name: customer_id
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: ok
`;

function surface(label: string): OrgSurface {
  return {
    id: `local/${label}`,
    kind: "sdk",
    language: "python",
    repo: { host: "github.com", owner: "", name: label, sha: "", defaultBranch: "" },
    dir: "",
    otherPackages: [],
    generator: { generator: "none", confidence: "none", markers: [], also: [] },
    provenance: "first-party",
    because: [],
    archived: false,
    pushedAt: "",
    description: "",
    manifests: [],
  };
}

/** Writes one Python SDK per label into its own folder and returns the inventory and sources that read them in place. */
function fleet(name: string, sdks: Record<string, { body: string; extra?: Record<string, string> }>): { inventory: OrgInventory; sources: Map<string, { root: string; label: string; shown: string }> } {
  const sources = new Map<string, { root: string; label: string; shown: string }>();
  for (const [label, sdk] of Object.entries(sdks)) {
    const root = join(dir, name, label);
    mkdirSync(join(root, "harbor_ml"), { recursive: true });
    writeFileSync(join(root, "harbor_ml/__init__.py"), sdk.body);
    writeFileSync(join(root, "pyproject.toml"), `[project]\nname = "harbor-ml-${label}"\nversion = "0.1.0"\n`);
    for (const [file, text] of Object.entries(sdk.extra ?? {})) writeFileSync(join(root, file), text);
    sources.set(`local/${label}`, { root, label, shown: root });
  }
  const inventory: OrgInventory = {
    schema: "lockstep.inventory/v1",
    org: "harbor",
    logins: [],
    input: { kind: "org", login: "harbor" },
    scannedAt: "2026-12-06T12:00:00.000Z",
    apis: [{ id: "", name: "harbor", specs: [], surfaces: Object.keys(sdks).map(surface) }],
    skipped: [],
    limits: { restCalls: 0, rawFetches: 0, registryCalls: 0, gitFetches: 0, clones: 0, wallMs: 0, offline: true, complete: true },
  };
  return { inventory, sources };
}

async function judge(name: string, sdks: Record<string, { body: string; extra?: Record<string, string> }>, spec: string[]): Promise<JudgedFinding[]> {
  const { inventory, sources } = fleet(name, sdks);
  const core = await judgeInventory({ inventory, facts: { facts: [], notCompared: [] }, factsReport: NO_FACTS_REPORT, options: judgedOptions({ spec, docs: undefined }), sources }, testRuntime());
  return core.findings;
}

const about = (rows: readonly JudgedFinding[], tail: string): JudgedFinding | undefined => rows.find((row) => row.finding.operationKey?.endsWith(tail));
const side = (row: JudgedFinding, source: string): Evidence[] => row.finding.evidence.filter((item) => item.source === source && item.file && item.line);

describe("spanLine: the line near a call that writes its route", () => {
  const file = [
    "class Customers:", // 1
    "    def notes(self, customer_id):", // 2
    "        # see /v1/customers in the docs", // 3
    "        v1_client = self._client", // 4
    '        path = "/v1/customers/" + customer_id', // 5
    "        return v1_client._request(", // 6
    '            "GET",', // 7
    "            path,", // 8
    "        )", // 9
    '        other = "/v1/other"', // 10
  ];
  const lines = { text: (at: { file: string; line: number }) => file[at.line - 1] };
  const at = (line: number) => ({ file: "sdk.py", line });

  it("reads down through the open call, then up to the def line", () => {
    expect(spanLine(at(6), "v1", lines)).toEqual({ at: at(5), text: file[4] });
  });

  it("does not cite a comment or a name that holds the segment, and does not read past the call or the def", () => {
    expect(spanLine(at(4), "v1", lines)).toBeUndefined(); // up: a comment (3), then the def (2); down: the line holds no open call
    expect(spanLine(at(9), "other", lines)).toBeUndefined(); // the call is closed on its own line: line 10 is not read
    const before = { text: (ref: { file: string; line: number }) => ['    x = "/v1/a"', "def f():", "    return go("][ref.line - 1] };
    expect(spanLine(at(3), "v1", before)).toBeUndefined(); // line 1 is above the def of line 2
  });

  it("takes a path string after an interpolation, and not a URL or a route in prose", () => {
    const text = ["def get(self):", '    """Calls GET /v1/items, see https://docs.example.test/v1/items."""', '    url = f"{self.base}/v1/items"', "    return self.http.get(url)"];
    const reader = { text: (ref: { file: string; line: number }) => text[ref.line - 1] };
    expect(spanLine(at(4), "v1", reader)).toEqual({ at: at(3), text: text[2] });
    expect(spanLine(at(3), "v1", reader)).toBeUndefined(); // line 2 holds v1 only after a space and after a host
  });
});

describe("evidence check on a request written over several lines", () => {
  it("shows the undocumented call when its kind passes the ledger: the SDK side cites the line that holds the route", async () => {
    writeFileSync(join(dir, "spec.yaml"), SPEC);
    const rows = await judge("down", { python: { body: CLIENT + CUSTOMERS + WIPE } }, [join(dir, "spec.yaml")]);
    const wipe = about(rows, "/wipe");
    expect(wipe, "the reader reports the undocumented DELETE .../wipe").toBeDefined();
    expect(wipe!.hiddenBecause).not.toBe("evidence-incomplete");
    expect(wipe!.disposition).toBe("shown");
    // The cited line is the one two lines below the call, the one that writes the path.
    expect(side(wipe!, "sdk:python").some((item) => item.excerpt?.includes('"/v1/customers/" + customer_id + "/wipe"'))).toBe(true);
  }, 120_000);

  it("cites the line above the call that puts the path in a variable, inside the same function only", async () => {
    writeFileSync(join(dir, "spec.yaml"), SPEC);
    const rows = await judge("up", { python: { body: CLIENT + CUSTOMERS + NOTES } }, [join(dir, "spec.yaml")]);
    const notes = about(rows, "/notes");
    expect(notes, "the reader reports the undocumented GET .../notes").toBeDefined();
    expect(notes!.disposition).toBe("shown");
    expect(side(notes!, "sdk:python").some((item) => item.excerpt?.startsWith('path = "/v1/customers/"'))).toBe(true);
  }, 120_000);

  it("gives a finding against the other SDKs a consensus side: the line of another SDK that sends the nearest operation", async () => {
    const rows = await judge("consensus", { a: { body: CLIENT + CUSTOMERS }, b: { body: CLIENT + CUSTOMERS }, c: { body: CLIENT + CUSTOMERS + WIPE } }, []);
    const wipe = about(rows, "/wipe");
    expect(wipe, "c sends DELETE .../wipe and neither a nor b does").toBeDefined();
    expect(wipe!.surface).toBe("local/c");
    const consensus = side(wipe!, "consensus");
    expect(consensus.length, JSON.stringify(wipe!.finding.evidence)).toBeGreaterThan(0);
    // Written as PR 4 writes a consensus row, "<label>:<file>", and in a member other than c.
    expect(consensus.every((item) => /^(a|b):harbor_ml\/__init__\.py$/.test(item.file!))).toBe(true);
    expect(wipe!.hiddenBecause).not.toBe("evidence-incomplete");
    expect(wipe!.disposition).toBe("shown");
  }, 120_000);

  it("opens a spec shipped inside an SDK folder there, not in the folder the run started from", async () => {
    const embedded = SPEC.replace("    get:\n      operationId: retrieveCustomer", "    get:\n      deprecated: true\n      operationId: retrieveCustomer");
    const rows = await judge("embedded", { python: { body: CLIENT + CUSTOMERS, extra: { "openapi.yaml": embedded } } }, []);
    const retrieve = rows.find((row) => row.kind === "deprecated-still-shipped");
    expect(retrieve, `kinds: ${rows.map((row) => row.kind).join(", ")}`).toBeDefined();
    expect(side(retrieve!, "spec").map((item) => item.file)).toContain("openapi.yaml");
    expect(retrieve!.hiddenBecause).not.toBe("evidence-incomplete");
    expect(retrieve!.disposition).toBe("shown");
  }, 120_000);
});
