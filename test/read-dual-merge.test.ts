// The dual read (old extractor next to a syntax frontend) and one request read in two spellings. A synthetic
// client in the shape of jotform-api-php (GPL-2.0, so not copied): a base `/v1` the code adds, which the old
// extractor does not see, and an output-type option whose non-default branch appends `.xml` to the path.
import { describe, expect, it } from "vitest";
import { readSnippetModel } from "./helpers/read.js";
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
