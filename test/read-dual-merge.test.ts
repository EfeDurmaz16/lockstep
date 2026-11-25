// The dual read (old extractor next to a syntax frontend) and one request read in two spellings. A synthetic
// client in the shape of jotform-api-php (GPL-2.0, so not copied): a base `/v1` the code adds, which the old
// extractor does not see, and an output-type option whose non-default branch appends `.xml` to the path.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureFiles, readSnippetModel } from "./helpers/read.js";
import type { SdkModel } from "../src/read/model.js";

const PHP = [
  "<?php",
  "class Api {",
  "  public $baseURL = 'https://api.example.com';",
  "  private $outputType;",
  "  private $apiVersion = 'v1';",
  "  public function __construct($apiKey = '', $outputType = 'json') { $this->outputType = strtolower($outputType); }",
  "  private function executeHttpRequest($path, $params = array(), $method = 'GET') {",
  "    if ($this->outputType != 'json') {",
  '      $path = "{$path}.xml";',
  "    }",
  "    $url = implode('/', [$this->baseURL, $this->apiVersion, $path]);",
  "    $ch = curl_init();",
  "    curl_setopt($ch, CURLOPT_URL, $url);",
  "    if ($method == 'POST') {",
  "      curl_setopt($ch, CURLOPT_POST, true);",
  "    }",
  "    $result = curl_exec($ch);",
  "    return $result;",
  "  }",
  "  public function getUser() { return $this->executeHttpRequest('user', array(), 'GET'); }",
  "  public function createForm($form) { return $this->executeHttpRequest('user/forms', $form, 'POST'); }",
  "}",
  "",
].join("\n");

const routes = (model: SdkModel): string[] => [...new Set(model.requests.map((fact) => `${fact.verb} ${fact.pathTemplate}`))].sort();

describe("one request read by two producers or in two format variants", () => {
  it("PHP dual read: one route per operation, with the /v1 the code sends and no .xml variant", async () => {
    // OLD (93b3233a): GET /user (old extractor), GET /v1/user and GET /v1/user.xml (evaluator), each its own
    // request, so each undocumented operation was up to three sdk-only findings.
    const model = await readSnippetModel("php", { "Api.php": PHP }, { legacy: "dual" });
    expect(routes(model)).toEqual(["GET /v1/user", "POST /v1/user/forms"]);
  });

  it("the frontend alone reads the same routes", async () => {
    const model = await readSnippetModel("php", { "Api.php": PHP });
    expect(routes(model)).toEqual(["GET /v1/user", "POST /v1/user/forms"]);
  });
});

const PHP_FIXTURES = join(import.meta.dirname, "fixtures", "read", "php");

describe("the dual read keeps what the frontend saw further", () => {
  it("shopify-api-php: an operation key handed to a package method is no path when the file declares route records", async () => {
    // OLD (165eb7c7): the old extractor read `parent::request("get", "checkouts", ...)` as GET /checkouts, a
    // phantom (the record says checkouts.json under /admin/api), and its blind spot hid the evaluator's unread site.
    const model = await readSnippetModel("php", fixtureFiles(join(PHP_FIXTURES, "shopify-dual")), { legacy: "dual" });
    expect(routes(model)).toEqual([]);
    expect(model.unread.filter((site) => site.impl === "AbandonedCheckout.checkouts").map((site) => site.reason)).toEqual(["dynamic-path"]);
  });

  it("ory client-php: a model setter the frontend proved quiet is neither a request nor an unread site", async () => {
    // OLD (165eb7c7): `$this->setIfExists('kratosCourierHttpRequestConfigMethod', $data ?? [], 'POST')` was a POST
    // fact and every setIfExists line a verb-unknown unread site (2833 on the whole SDK, so it was never judged).
    const model = await readSnippetModel("php", fixtureFiles(join(PHP_FIXTURES, "ory-model")), { legacy: "dual" });
    expect(routes(model)).toEqual([]);
    expect(model.unread).toEqual([]);
  });

  it("a setter that calls a method of an object the reader does not know is not quiet", async () => {
    // The same lines, with the container written through an unknown store: the old extractor's sites stay.
    const files = fixtureFiles(join(PHP_FIXTURES, "ory-model"));
    const [rel, text] = Object.entries(files)[0]!;
    const changed = text.replace("$this->container[$variableName] = $fields[$variableName] ?? $defaultValue;", "$this->store->put($variableName, $fields[$variableName] ?? $defaultValue);");
    expect(changed).not.toBe(text);
    const model = await readSnippetModel("php", { ...files, [rel]: changed }, { legacy: "dual" });
    expect(model.unread.length).toBeGreaterThan(0);
  });
});
