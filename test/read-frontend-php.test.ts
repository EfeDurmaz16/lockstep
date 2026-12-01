import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Expr, FnIR, ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import type { RequestFact, SdkModel } from "../src/read/model.js";
import { PHP_SINKS } from "../src/read/sinks/php.js";
import { fixtureFiles, readSnippet, readSnippetModel, readSnippetRoutes, type SnippetFiles } from "./helpers/read.js";

// PHP on the tree-sitter walker (maps/php.ts) and the PHP sink rows (sinks/php.ts), read through the one reader.
// Fixtures under test/fixtures/read/php are excerpts of public SDKs at a pinned commit (each file names its
// source, commit and license); the inline snippets are library idioms and the PHP cases of the routes test files.

const FIXTURES = join(import.meta.dirname, "fixtures", "read", "php");

function routes(facts: readonly RequestFact[]): string[] {
  return [...new Set(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`))].sort();
}

function factFor(facts: readonly RequestFact[], route: string): RequestFact {
  const found = facts.find((fact) => `${fact.verb} ${fact.pathTemplate}` === route);
  if (!found) throw new Error(`no fact ${route}; have ${routes(facts).join(", ")}`);
  return found;
}

function lastRule(fact: RequestFact): string | undefined {
  return fact.via?.at(-1)?.rule;
}

function unread(model: SdkModel): string[] {
  return model.unread.map((site) => `${site.reason} ${site.impl}`).sort();
}

async function lowerSnippet(files: SnippetFiles): Promise<ProgramFacts> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-php-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    const sources = listSourceFiles(dir, { languages: ["php"] }).files.filter((file) => file.language === "php");
    const lowered = await lowerTree("php", sources);
    expect(lowered.grammarMissing).toBeUndefined();
    return lowered.facts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fn(facts: ProgramFacts, suffix: string): FnIR {
  const found = facts.fns.find((entry) => entry.id.endsWith(suffix));
  if (!found) throw new Error(`no function ${suffix}; have ${facts.fns.map((entry) => entry.id).join(", ")}`);
  return found;
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, entry: unknown) => (key === "at" ? undefined : entry))) as T;
}

const lit = (v: string): Expr => ({ k: "lit", v, at: { file: "", line: 0 } });
const local = (name: string): Expr => ({ k: "var", name, at: { file: "", line: 0 } });
const self: Expr = local("self");
const field = (obj: Expr, name: string): Expr => ({ k: "field", obj, name, at: { file: "", line: 0 } });

describe("PHP fixtures from public SDKs", () => {
  it("getresponse-api-php: an options array with CURLOPT_URL, CURLOPT_POST and CURLOPT_CUSTOMREQUEST handed to curl_setopt_array, sent by curl_exec", async () => {
    const facts = await readSnippet("php", fixtureFiles(join(FIXTURES, "getresponse")));
    expect(routes(facts)).toEqual(["DELETE /v3/search-contacts/{id}", "GET /v3/accounts", "POST /v3/campaigns"]);
    for (const fact of facts) expect(lastRule(fact)).toBe("php/curl.exec");
    expect(factFor(facts, "POST /v3/campaigns").provenance).toMatchObject({ verb: "summary", path: "summary" });
  });

  it("ory client-php (openapi-generator): new Request('DELETE', $host . $resourcePath) returned by the builder and sent by Guzzle send", async () => {
    const facts = await readSnippet("php", fixtureFiles(join(FIXTURES, "ory")));
    expect(routes(facts)).toEqual(["DELETE /v2alpha1/admin/importedApiKeys/{key_id}"]);
    const fact = factFor(facts, "DELETE /v2alpha1/admin/importedApiKeys/{key_id}");
    expect(lastRule(fact)).toBe("php/guzzle.send");
    expect(fact.impl).toBe("ApiKeysApi.adminDeleteImportedApiKeyWithHttpInfo");
    // The host is the Configuration field's literal, read through the constructor parameter's declared type.
    expect(fact.prefixUnknown).toBe(false);
  });

  it("ory client-php: a {placeholder} filled by a computed value stays the placeholder, never the value's literal branches", async () => {
    // ObjectSerializer::toString returns 'true' or 'false' for a bool: those are no paths of their own.
    const facts = await readSnippet("php", fixtureFiles(join(FIXTURES, "ory")));
    expect(routes(facts).some((route) => /\/(true|false)$/.test(route))).toBe(false);
  });

  it("checkout-sdk-php: $this->baseUri . $path with a path that has no leading slash reads the path, never {baseUri}payments", async () => {
    // OLD (93b3233a): GET /{baseUri}ideal-external and 35 more shapes no spec path can match.
    const facts = await readSnippet("php", {
      "lib/ApiClient.php": [
        "<?php",
        "namespace Checkout;",
        "use GuzzleHttp\\Client;",
        "class ApiClient {",
        "  private Client $client;",
        "  private $baseUri;",
        "  public function __construct($configuration, ?string $baseUri = null) {",
        "    $this->client = new Client();",
        "    $this->baseUri = $baseUri !== null ? $baseUri : $configuration->getEnvironment()->getBaseUri();",
        "  }",
        "  public function get(string $path) { return $this->client->request('GET', $this->getRequestUrl($path)); }",
        "  private function getRequestUrl(string $path): string { return $this->baseUri . $path; }",
        "}",
      ].join("\n"),
      "lib/IdealClient.php": [
        "<?php",
        "namespace Checkout;",
        "class IdealClient {",
        '  const IDEAL_EXTERNAL_PATH = "ideal-external";',
        "  private ApiClient $apiClient;",
        "  public function __construct(ApiClient $apiClient) { $this->apiClient = $apiClient; }",
        "  public function getInfo() { return $this->apiClient->get(self::IDEAL_EXTERNAL_PATH); }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["GET /ideal-external"]);
  });

  it("intercom-php (Fern): RawClient::encodePathParam($id) is the segment's value, never its is_bool branch's 'true' or 'false'", async () => {
    // OLD (93b3233a): the evaluator followed encodePathParam's body, so GET /calls/true and /calls/false were read
    // next to the call (113 phantom shapes on intercom-php), and the dialect pack read GET /calls without the id.
    const model = await readSnippetModel("php", fixtureFiles(join(FIXTURES, "intercom")));
    expect(model.generator?.name).toBe("fern");
    const all = routes(model.requests);
    expect(all.some((route) => /\/(true|false)(\/|$)/.test(route))).toBe(false);
    expect(all).toEqual(["GET /calls/{callId}", "GET /calls/{callId}/recording"]);
    const evaluator = model.requests.filter((fact) => fact.via?.some((step) => step.rule === "php/fern.sendRequest"));
    expect(routes(evaluator)).toEqual(all);
  });

  it("brevo-php (Fern): RawClient sendRequest(new JsonApiRequest(path: ..., method: HttpMethod::GET)) with the .fernignore marker", async () => {
    const model = await readSnippetModel("php", fixtureFiles(join(FIXTURES, "brevo")));
    expect(model.generator?.name).toBe("fern");
    // The Fern dialect pack reads the same call; the fact's via names the sink row the evaluator bound.
    const facts = model.requests.filter((fact) => fact.via?.some((step) => step.rule === "php/fern.sendRequest"));
    expect(routes(facts)).toEqual(["GET /account", "GET /organization/activities"]);
    expect(factFor(facts, "GET /account").impl).toBe("AccountClient.getAccount");
  });

  it("docusign-esign-php-client (Swagger Codegen 2): $this->apiClient->callApi($resourcePath, 'DELETE', ...) after updateResourcePath", async () => {
    const model = await readSnippetModel("php", fixtureFiles(join(FIXTURES, "docusign")));
    expect(model.generator?.name).toBe("swagger-codegen");
    const facts = model.requests;
    expect(routes(facts)).toEqual(["DELETE /v2.1/accounts/{accountId}"]);
    const fact = factFor(facts, "DELETE /v2.1/accounts/{accountId}");
    expect(lastRule(fact)).toBe("php/swagger-codegen.callApi");
    expect(fact.provenance.verb).toBe("literal");
  });

  it("firecrawl-php: the package's own FirecrawlHttpClient post() reaches Guzzle request($method, $url) on a field typed ClientInterface", async () => {
    const facts = await readSnippet("php", fixtureFiles(join(FIXTURES, "firecrawl")));
    expect(routes(facts)).toEqual(["DELETE /v2/scrape/{jobId}/interact", "POST /v2/scrape"]);
    const fact = factFor(facts, "POST /v2/scrape");
    expect(fact.via?.map((step) => step.rule)).toEqual(["field-declared-type", "self-call", "php/guzzle.request"]);
    expect(fact.impl).toBe("FirecrawlClient.scrape");
  });

  it("shopify-api-php (PA-15): $PATHS rows read by the table rule; parent::request through getPath() is an unread site, never a guessed path", async () => {
    const model = await readSnippetModel("php", fixtureFiles(join(FIXTURES, "shopify")));
    const table = model.requests.filter((fact) => lastRule(fact) === "record-method-path");
    expect(routes(table)).toContain("DELETE /blogs/{blog_id}/articles/{id}.json");
    // Every request comes from the $PATHS table: the evaluator reads none, because getPath() fills the path
    // with preg_replace_callback over the table, which it cannot follow.
    expect(model.requests.filter((fact) => lastRule(fact) !== "record-method-path")).toEqual([]);
    const sites = model.unread.filter((site) => site.callee === "client.sendRequest");
    expect(sites.map((site) => site.reason)).toContain("dynamic-path");
    expect(sites.every((site) => site.pathPrefix === undefined)).toBe(true);
  });
});

describe("PHP library idioms", () => {
  it("PSR-17: createRequest($method, $uri) and its with*() calls, sent with PSR-18 sendRequest (mailgun/mailgun-php@181ddb69 RequestBuilder shape, MIT)", async () => {
    // OLD (165eb7c7): a request built by a PSR-17 factory was no library object, so every send was a dynamic-path site.
    const facts = await readSnippet("php", {
      "src/HttpClient/RequestBuilder.php": [
        "<?php",
        "namespace Mailgun\\HttpClient;",
        "use Http\\Discovery\\Psr17FactoryDiscovery;",
        "use Psr\\Http\\Message\\RequestFactoryInterface;",
        "use Psr\\Http\\Message\\RequestInterface;",
        "class RequestBuilder {",
        "  private $requestFactory;",
        "  public function create(string $method, string $uri, array $headers = []): RequestInterface {",
        "    $request = $this->getRequestFactory()->createRequest($method, $uri);",
        "    foreach ($headers as $name => $value) {",
        "      $request = $request->withAddedHeader($name, $value);",
        "    }",
        "    return $request;",
        "  }",
        "  private function getRequestFactory(): RequestFactoryInterface {",
        "    if (null === $this->requestFactory) {",
        "      $this->requestFactory = Psr17FactoryDiscovery::findRequestFactory();",
        "    }",
        "    return $this->requestFactory;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "src/Api/Domain.php": [
        "<?php",
        "namespace Mailgun\\Api;",
        "use Mailgun\\HttpClient\\RequestBuilder;",
        "use Psr\\Http\\Client\\ClientInterface;",
        "class Domain {",
        "  public function __construct(private ClientInterface $httpClient, private RequestBuilder $requestBuilder) {}",
        "  public function show(string $domain) {",
        "    return $this->httpClient->sendRequest($this->requestBuilder->create('GET', sprintf('/v4/domains/%s', $domain)));",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["GET /v4/domains/{domain}"]);
  });

  it("PSR-17: createUri($text) is the text, and withQuery() on it keeps the path (webscraping-ai/webscraping-ai-php@f6d77efe Client.php shape, MIT)", async () => {
    const facts = await readSnippet("php", {
      "src/Client.php": [
        "<?php",
        "namespace WebScrapingAI;",
        "use Psr\\Http\\Client\\ClientInterface;",
        "use Psr\\Http\\Message\\RequestFactoryInterface;",
        "use Psr\\Http\\Message\\UriFactoryInterface;",
        "class Client {",
        "  private string $baseUrl = 'https://api.webscraping.ai';",
        "  public function __construct(private ClientInterface $httpClient, private RequestFactoryInterface $requestFactory, private UriFactoryInterface $uriFactory) {}",
        "  public function html(string $url) { return $this->get('/html', ['url' => $url]); }",
        "  private function get(string $path, array $params) {",
        "    $uri = $this->uriFactory->createUri($this->baseUrl . $path);",
        "    $uri = $uri->withQuery(http_build_query($params));",
        "    $request = $this->requestFactory->createRequest('GET', $uri)->withHeader('Accept', 'application/json');",
        "    return $this->httpClient->sendRequest($request);",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["GET /html"]);
  });

  it("ltrim($path, '/') keeps the path; an unseen base before it is the origin (pusher/pusher-http-php@058d8464 Pusher.php shape, MIT)", async () => {
    // OLD (165eb7c7): ltrim was no builtin, so `$this->client->request('POST', ltrim($path, '/'))` had no path.
    const facts = await readSnippet("php", {
      "src/Pusher.php": [
        "<?php",
        "namespace Pusher;",
        "use GuzzleHttp\\Client;",
        "class Pusher {",
        "  private Client $client;",
        "  private array $settings;",
        "  public function __construct(array $options) { $this->settings = $options; $this->client = new Client(); }",
        "  public function trigger($body) { return $this->post('/events', $body); }",
        "  public function post(string $path, $body) {",
        "    $path = $this->settings['base_path'] . $path;",
        "    return $this->client->request('POST', ltrim($path, '/'), ['body' => $body]);",
        "  }",
        "}",
        "",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["POST /events"]);
  });

  it("Guzzle: request('GET', $uri), the verb helpers and their Async forms, with query and json options", async () => {
    const facts = await readSnippet("php", {
      "Api.php": [
        "<?php",
        "namespace Acme;",
        "use GuzzleHttp\\Client;",
        "class Api {",
        "  private Client $client;",
        "  public function __construct() { $this->client = new Client(['base_uri' => 'https://api.acme.test']); }",
        "  public function list($limit) { return $this->client->request('GET', '/v1/items', ['query' => ['limit' => $limit]]); }",
        "  public function create($name) { return $this->client->post('/v1/items', ['json' => ['name' => $name]]); }",
        "  public function remove($id) { return $this->client->deleteAsync(\"/v1/items/{$id}\"); }",
        "  public function patch($id) { return $this->client->requestAsync('PATCH', '/v1/items/' . $id); }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["DELETE /v1/items/{id}", "GET /v1/items", "PATCH /v1/items/{id}", "POST /v1/items"]);
    expect(lastRule(factFor(facts, "POST /v1/items"))).toBe("php/guzzle.verb");
    expect(factFor(facts, "GET /v1/items").query).toEqual(["limit"]);
    expect(factFor(facts, "POST /v1/items").body).toEqual(["name"]);
    expect(factFor(facts, "GET /v1/items").provenance).toMatchObject({ verb: "literal", path: "literal" });
  });

  it("PSR-7 and PSR-18: new Request('PUT', $url) sent by $client->sendRequest($request), and Guzzle send", async () => {
    const facts = await readSnippet("php", {
      "Api.php": [
        "<?php",
        "use Psr\\Http\\Client\\ClientInterface;",
        "use GuzzleHttp\\Psr7\\Request;",
        "class Api {",
        "  public function __construct(private ClientInterface $client) {}",
        "  public function put($id, $body) {",
        "    $request = new Request('PUT', 'https://api.acme.test/v2/things/' . rawurlencode($id), [], json_encode($body));",
        "    return $this->client->sendRequest($request);",
        "  }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["PUT /v2/things/{id}"]);
    expect(lastRule(factFor(facts, "PUT /v2/things/{id}"))).toBe("php/psr18.sendRequest");
  });

  it("a URL whose first part the reader cannot see, before a '/' literal, is an origin, never a path segment (ory client-php getHostString)", async () => {
    const facts = await readSnippet("php", {
      "Api.php": [
        "<?php",
        "use Psr\\Http\\Client\\ClientInterface;",
        "use GuzzleHttp\\Psr7\\Request;",
        "class Api {",
        "  public function __construct(private ClientInterface $client) {}",
        "  public function get($id) {",
        "    $request = new Request('GET', Hosts::pick($this->settings, $this->index) . '/projects/' . rawurlencode($id));",
        "    return $this->client->sendRequest($request);",
        "  }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["GET /projects/{id}"]);
    expect(factFor(facts, "GET /projects/{id}").prefixUnknown).toBe(true);
  });

  it("Symfony HttpClient: $this->httpClient->request('POST', $url, ['json' => ...])", async () => {
    const facts = await readSnippet("php", {
      "Api.php": [
        "<?php",
        "use Symfony\\Contracts\\HttpClient\\HttpClientInterface;",
        "class Api {",
        "  public function __construct(private HttpClientInterface $httpClient) {}",
        "  public function send($to) { return $this->httpClient->request('POST', 'https://api.acme.test/emails', ['json' => ['to' => $to]]); }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["POST /emails"]);
    expect(factFor(facts, "POST /emails").body).toEqual(["to"]);
  });

  it("cURL: a switch on the caller's verb with CURLOPT_POST in one arm and CURLOPT_CUSTOMREQUEST in another, curl_init($url)", async () => {
    const facts = await readSnippet("php", {
      "Api.php": [
        "<?php",
        "class Api {",
        "  private function send($path, $method, $params = []) {",
        "    $ch = curl_init('https://api.acme.test/v1/' . $path);",
        "    switch ($method) {",
        "      case 'POST':",
        "        curl_setopt($ch, CURLOPT_POST, true);",
        "        curl_setopt($ch, CURLOPT_POSTFIELDS, $params);",
        "        break;",
        "      case 'PUT':",
        "        curl_setopt($ch, CURLOPT_CUSTOMREQUEST, 'PUT');",
        "        curl_setopt($ch, CURLOPT_POSTFIELDS, $params);",
        "        break;",
        "    }",
        "    $out = curl_exec($ch);",
        "    curl_close($ch);",
        "    return $out;",
        "  }",
        "  public function get($id) { return $this->send(\"items/{$id}\", 'GET'); }",
        "  public function create($p) { return $this->send('items', 'POST', $p); }",
        "  public function update($id, $p) { return $this->send(\"items/{$id}\", 'PUT', $p); }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["GET /v1/items/{id}", "POST /v1/items", "PUT /v1/items/{id}"]);
    for (const fact of facts) expect(lastRule(fact)).toBe("php/curl.exec");
  });

  it("cURL: CURLOPT_POSTFIELDS alone is a POST, as libcurl sends it", async () => {
    const facts = await readSnippet("php", {
      "Api.php": "<?php\nclass Api {\n  public function track($e) {\n    $ch = curl_init();\n    curl_setopt($ch, CURLOPT_URL, 'https://api.acme.test/events');\n    curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($e));\n    return curl_exec($ch);\n  }\n}\n",
    });
    expect(routes(facts)).toEqual(["POST /events"]);
  });

  it("sprintf, vsprintf, str_replace and strtr fill a path; a match expression's arms are alternative verbs", async () => {
    const facts = await readSnippet("php", {
      "Api.php": [
        "<?php",
        "use GuzzleHttp\\ClientInterface;",
        "class Api {",
        "  const ITEM = '/v1/items/{id}';",
        "  public function __construct(private ClientInterface $client) {}",
        "  public function a($id) { return $this->client->request('GET', sprintf('/v1/a/%s', $id)); }",
        "  public function b($id, $x) { return $this->client->request('GET', vsprintf('/v1/b/%s/%s', [$id, $x])); }",
        "  public function c($id) { return $this->client->request('GET', str_replace('{id}', $id, self::ITEM)); }",
        "  public function d($id, $sub) { return $this->client->request('GET', strtr('/v1/d/{id}/{sub}', ['{id}' => $id, '{sub}' => $sub])); }",
        "  public function e($id, $hard) { return $this->client->request(match ($hard) { true => 'DELETE', default => 'PATCH' }, '/v1/e/' . $id); }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["DELETE /v1/e/{id}", "GET /v1/a/{id}", "GET /v1/b/{id}/{x}", "GET /v1/d/{id}/{sub}", "GET /v1/items/{id}", "PATCH /v1/e/{id}"]);
  });

  it("a verb-named call on an untyped object is an unread site name-guess-only and no fact", async () => {
    const model = await readSnippetModel("php", {
      "Api.php": "<?php\nclass Api {\n  public function __construct($http) { $this->http = $http; }\n  public function list() { return $this->http->get('/v1/users'); }\n}\n",
    });
    expect(model.requests).toEqual([]);
    expect(unread(model)).toEqual(["name-guess-only Api.list"]);
  });

  it("a package's own $client->get() in a file that imports no HTTP library binds no sink row (Asana Gen bases)", async () => {
    const facts = await readSnippet("php", {
      "Base.php": "<?php\nclass AttachmentsBase {\n  public function __construct($client) { $this->client = $client; }\n  public function getAttachment($gid) { $path = '/attachments/{attachment_gid}'; $path = str_replace('{attachment_gid}', $gid, $path); return $this->client->get($path, [], []); }\n}\n",
    });
    expect(facts).toEqual([]);
  });
});

describe("PHP package classes and library rows", () => {
  it("a package class held under a library receiver name is read through its own method, never the Guzzle row", async () => {
    // Before, $this->client->post('/v1/x') bound php/guzzle by the name `client` and read POST, not the PUT it sends.
    const facts = await readSnippet("php", {
      "src/Http.php": ["<?php", "namespace Acme;", "use GuzzleHttp\\Client;", "class Http {", "  private Client $guzzle;", "  public function __construct(Client $guzzle) { $this->guzzle = $guzzle; }", "  public function post(string $path) { return $this->guzzle->request('PUT', $path); }", "}"].join("\n"),
      "src/Api.php": ["<?php", "namespace Acme;", "use GuzzleHttp\\Client;", "class Api {", "  private Http $client;", "  public function __construct(Http $client) { $this->client = $client; }", "  public function create() { return $this->client->post('/v1/x'); }", "}"].join("\n"),
    });
    expect(routes(facts)).toEqual(["PUT /v1/x"]);
  });
});

describe("PHP SDK runtime helpers", () => {
  it("Speakeasy 1.x Utils::generateUrl($baseUrl, '/addresses/{AddressId}', ...) is its template (shippo-php-sdk shape)", async () => {
    // Before this helper, generateUrl's body was not foldable and every such send was dynamic-path.
    const facts = await readSnippet("php", {
      ".speakeasy/gen.lock": 'speakeasyVersion: "1.0.0"\n',
      "src/Addresses.php": [
        "<?php",
        "// Code generated by Speakeasy (https://speakeasyapi.dev). DO NOT EDIT.",
        "namespace Shippo\\API;",
        "class Addresses {",
        "  public function get(string $addressId) {",
        "    $baseUrl = $this->sdkConfiguration->getServerUrl();",
        "    $url = Utils\\Utils::generateUrl($baseUrl, '/addresses/{AddressId}', Operations\\GetAddressRequest::class, $request);",
        "    $httpResponse = $this->sdkConfiguration->securityClient->request('GET', $url, $options);",
        "    return $httpResponse;",
        "  }",
        "}",
      ].join("\n"),
    });
    expect(routes(facts)).toEqual(["GET /addresses/{AddressId}"]);
    expect(lastRule(facts[0]!)).toBe("php/speakeasy.request");
  });
});

describe("PHP lowering", () => {
  it("namespace and use declarations: one ImportIR per name, group and alias, with `/` for `\\`", async () => {
    const facts = await lowerSnippet({ "a.php": "<?php\nnamespace Acme\\Api;\nuse GuzzleHttp\\Client;\nuse GuzzleHttp\\Psr7\\{Request, Uri as U};\nuse function Acme\\helper;\nclass A {}\n" });
    expect(facts.imports.map((imp) => `${imp.local} ${imp.from} ${imp.imported}`)).toEqual(["Client GuzzleHttp Client", "Request GuzzleHttp/Psr7 Request", "U GuzzleHttp/Psr7 Uri", "helper Acme helper"]);
    expect(facts.classes.map((cls) => cls.id)).toEqual(["a.php#Acme.Api.A"]);
  });

  it("constructor promotion: typed fields, and self.<name> = $<name> at the top of the constructor; a used trait is a base", async () => {
    const facts = await lowerSnippet({
      "a.php": "<?php\ntrait Sends { public function send() {} }\nclass A extends B {\n  use Sends;\n  public function __construct(private readonly ?Client $http, protected string $base = 'x') { $this->ready = true; }\n}\n",
    });
    const cls = facts.classes.find((entry) => entry.name === "A")!;
    expect(cls.bases).toEqual(["B", "Sends"]);
    expect(plain(cls.fields)).toEqual(
      plain([
        { name: "http", type: "Client", value: { k: "param", index: 0, name: "http" } },
        { name: "base", type: "string", value: { k: "param", index: 1, name: "base" } },
        { name: "ready", value: { k: "bool", v: true } },
      ]),
    );
    const ctor = fn(facts, "A.__construct");
    expect(plain(ctor.assigns.map((entry) => [entry.target, entry.value]))).toEqual(
      plain([
        ["self.http", { k: "param", index: 0, name: "http" }],
        ["self.base", { k: "param", index: 1, name: "base" }],
        ["self.ready", { k: "bool", v: true }],
      ]),
    );
  });

  it("class constants and static properties, self:: and static:: as self, parent:: as super, Foo::class as its name", async () => {
    const facts = await lowerSnippet({
      "a.php": "<?php\nclass A extends B {\n  const PATH = '/x';\n  protected static $PATHS = [['http_method' => 'get', 'path' => 'a.json']];\n  public function f() { $a = self::PATH; $b = static::$PATHS; $c = parent::request('get'); $d = A::class; }\n}\n",
    });
    const cls = facts.classes.find((entry) => entry.name === "A")!;
    expect(plain(cls.constants)).toEqual(plain({ PATH: lit("/x"), PATHS: { k: "arr", items: [{ k: "obj", entries: [{ key: "http_method", value: lit("get") }, { key: "path", value: lit("a.json") }], spreads: [] }] } }));
    const f = fn(facts, "A.f");
    expect(plain(f.assigns.map((entry) => entry.value))).toEqual(
      plain([field(self, "PATH"), field(self, "PATHS"), { k: "call", callee: field(local("super"), "request"), args: [{ value: lit("get") }] }, lit("A")]),
    );
  });

  it("if/elseif/else, switch with fall-through cases, try/catch and foreach number their branches and arms", async () => {
    const facts = await lowerSnippet({
      "a.php": [
        "<?php",
        "function f($m, $segs) {",
        "  if ($m == 'GET') { $x = 1; } elseif ($m === 'POST') { $x = 2; } else { $x = 3; }",
        "  switch ($m) { case 'A': case 'B': $y = 1; break; default: $y = 2; }",
        "  try { $z = 1; } catch (\\Exception $e) { $z = 2; }",
        "  $p = '/x';",
        "  foreach ($segs as $s) { $p .= '/' . $s; }",
        "}",
      ].join("\n"),
    });
    const f = fn(facts, "#f");
    const arms = (target: string) => f.assigns.filter((entry) => entry.target === target).map((entry) => [entry.branch, entry.arm]);
    const x = arms("x");
    expect(new Set(x.map(([branch]) => branch)).size).toBe(1);
    expect(x.map(([, arm]) => arm)).toEqual([0, 1, 2]);
    expect(arms("y").map(([, arm]) => arm)).toEqual([0, 1]);
    expect(arms("z")[0]![1]).toBeUndefined();
    expect(arms("z")[1]![1]).toBe(0);
    expect(f.assigns.find((entry) => entry.target === "y")!.guard).toEqual([{ test: { k: "param", index: 0, name: "m" }, eq: ["A", "B"] }]);
    const join = f.assigns.find((entry) => entry.target === "p" && entry.value.k === "loopJoin");
    expect(plain(join?.value)).toEqual(plain({ k: "loopJoin", seed: local("p"), each: local("s"), over: { k: "param", index: 1, name: "segs" }, sep: "/" }));
  });

  it("an else arm is not guarded by the negation of a condition its guards are only part of", async () => {
    // `$data && $verb == 'GET'` is false for a GET without data too, so the else arm takes no `$verb != 'GET'`.
    const facts = await lowerSnippet({
      "a.php": ["<?php", "function f($verb, $data) {", "  if ($data && $verb == 'GET') { $x = 1; } else { $x = 2; }", "  if ($verb == 'GET') { $y = 1; } else { $y = 2; }", "}"].join("\n"),
    });
    const f = fn(facts, "#f");
    const guards = (target: string) => f.assigns.filter((entry) => entry.target === target).map((entry) => entry.guard ?? []);
    const verb = { k: "param", index: 0, name: "verb" };
    expect(plain(guards("x"))).toEqual([[{ test: verb, eq: ["GET"] }], []]);
    expect(plain(guards("y"))).toEqual([[{ test: verb, eq: ["GET"] }], [{ test: verb, eq: ["GET"], negate: true }]]);
  });

  it("closures, arrow functions, the string forms and PHP 8 attributes", async () => {
    const facts = await lowerSnippet({
      "a.php": [
        "<?php",
        "class A {",
        "  #[Route('/users/{id}', methods: ['GET'])]",
        "  public function f($id) {",
        "    $g = function ($q) use ($id) { return $q; };",
        "    $h = fn($q) => $q . $id;",
        "    $s = \"/a/{$id}/$id\";",
        "    $t = 'it\\'s';",
        "    $u = <<<EOT",
        "      /b/{$id}",
        "      EOT;",
        "    $v = <<<'EOT'",
        "      /c/{$id}",
        "      EOT;",
        "  }",
        "}",
      ].join("\n"),
    });
    const f = fn(facts, "A.f");
    expect(f.annotations.map((entry) => entry.name)).toEqual(["Route"]);
    expect(plain(f.annotations[0]!.args)).toEqual(plain([{ value: lit("/users/{id}") }, { name: "methods", value: { k: "arr", items: [lit("GET")] } }]));
    const value = (target: string) => plain(f.assigns.find((entry) => entry.target === target)!.value);
    expect(value("g")).toMatchObject({ k: "lambda" });
    expect(value("h")).toMatchObject({ k: "lambda" });
    const id = { k: "param", index: 0, name: "id" };
    expect(value("s")).toEqual(plain({ k: "concat", parts: [lit("/a/"), id, lit("/"), id] }));
    expect(value("t")).toEqual(plain(lit("it's")));
    expect(value("u")).toEqual(plain({ k: "concat", parts: [lit("/b/"), id] }));
    expect(value("v")).toEqual(plain(lit("/c/{$id}")));
    expect(facts.fns.filter((entry) => entry.name.startsWith("<lambda:")).length).toBe(2);
  });

  it("a backed enum is an EnumIR, a pure enum's members are their names", async () => {
    const facts = await lowerSnippet({ "a.php": "<?php\nenum Verb: string { case Get = 'GET'; case Post = 'POST'; }\nenum HttpMethod { case GET; case DELETE; }\n" });
    expect(facts.enums.map((entry) => [entry.name, entry.members])).toEqual([
      ["Verb", { Get: "GET", Post: "POST" }],
      ["HttpMethod", { GET: "GET", DELETE: "DELETE" }],
    ]);
  });

  it("a 5,000-method generated file and 3,000 nested ifs do not overflow the stack", async () => {
    const methods = Array.from({ length: 5000 }, (_, at) => `  public function op${at}($id) { return $this->client->request('GET', '/v1/op${at}/' . $id); }`);
    const big = `<?php\nuse GuzzleHttp\\ClientInterface;\nclass Big {\n  public function __construct(private ClientInterface $client) {}\n${methods.join("\n")}\n}\n`;
    const deep = `<?php\nfunction deep($a) {\n${"if ($a) {\n".repeat(3000)}$x = 'deep' . $a;\n${"}\n".repeat(3000)}}\n`;
    const facts = await lowerSnippet({ "Big.php": big, "Deep.php": deep });
    expect(facts.errors).toEqual([]);
    expect(facts.fns.filter((entry) => entry.owner === "Big").length).toBe(5001);
    expect(fn(facts, "#deep").assigns.map((entry) => entry.target)).toEqual(["x"]);
    const read = await readSnippet("php", { "Big.php": big });
    expect(read.length).toBe(5000);
  }, 120_000);

  it("the sink rows are reviewed rows of language php, runtime rows first", () => {
    expect(PHP_SINKS.every((row) => row.language === "php" && row.provenance === "manual")).toBe(true);
    const firstLibrary = PHP_SINKS.findIndex((row) => row.generator === undefined);
    expect(PHP_SINKS.slice(firstLibrary).every((row) => row.generator === undefined)).toBe(true);
  });
});

// The PHP cases of test/routes.test.ts, test/routes-real-styles.test.ts and test/routes-helpers.test.ts, read
// through readSnippet with the same inputs. Where the old expectation was a verb taken from a method name, the
// case says OLD and NEW in its title (design 5.8).
describe("routes test cases for PHP, through the one reader", () => {
  const FORMO = fixtureFiles(resolve("test/fixtures/fleet/php"));

  it("OLD Formo.php: 8 routes from {$var}, $var and dot paths through verb-named wrappers over curl_exec($this->prepare(...)); NEW prepare() is not in the package, so each curl_exec is an unread site dynamic-path and renameForm's untyped $this->http->request is unresolved-callee: no fact", async () => {
    const model = await readSnippetModel("php", FORMO);
    // The old wrapper names (executeGetRequest) never become verbs.
    expect(model.requests).toEqual([]);
    expect(unread(model)).toEqual([
      "dynamic-path Formo.createFormWebhook",
      "dynamic-path Formo.getForm",
      "dynamic-path Formo.getFormQuestions",
      "dynamic-path Formo.getForms",
      "dynamic-path Formo.getHistory",
      "dynamic-path Formo.getUser",
      "dynamic-path Formo.logoutUser",
      "unresolved-callee Formo.renameForm",
    ]);
  });

  it("Formo.php with prepare() writing a cURL handle: the {$var}, $var and dot paths read with the verbs the wrappers pass as literals", async () => {
    const files = {
      ...FORMO,
      "Formo.php": FORMO["Formo.php"]!.replace(
        "    private function executeGetRequest(",
        "    private function prepare($path, $method, $params) {\n        $ch = curl_init('https://api.formo.test/' . $path);\n        if ($method == 'POST') { curl_setopt($ch, CURLOPT_POST, true); curl_setopt($ch, CURLOPT_POSTFIELDS, $params); }\n        return $ch;\n    }\n\n    private function executeGetRequest(",
      ),
    };
    const routesView = await readSnippetRoutes("php", files);
    expect(routesView.callSites.map((site) => `${site.verb} ${site.path}`).sort()).toEqual(
      ["GET /user.json", "GET /user/forms.json", "GET /user/history.json", "GET /user/logout.json", "GET /form/{formID}.json", "GET /form/{formID}/questions.json", "POST /form/{formID}/webhooks.json"].sort(),
    );
    expect(routesView.callSites.some((site) => site.method === "Formo.option")).toBe(false);
  });

  it("resend-php Draft.php: a payload built by Payload::get and handed to $this->transporter->request is no request (no computed prefix dropped)", async () => {
    const model = await readSnippetModel("php", {
      "Draft.php": "<?php\nclass Draft {\n  public function get(string $inboxId, string $draftId) {\n    $payload = Payload::get(Inbox::path($inboxId) . '/drafts', $draftId);\n    return $this->transporter->request($payload);\n  }\n}\n",
    });
    expect(model.requests).toEqual([]);
  });

  it("docusign AccountsApi.php:2167: the response class name Swagger Codegen passes to callApi is never the path", async () => {
    const model = await readSnippetModel("php", {
      ".swagger-codegen/VERSION": "2.4.21",
      "AccountsApi.php": [
        "<?php",
        "class AccountsApi {",
        "  public function createWithHttpInfo($body = null) {",
        '    $resourcePath = "/v2.1/accounts";',
        '    $resourcePath = str_replace("{format}", "json", $resourcePath);',
        "    list($response, $statusCode, $httpHeader) = $this->apiClient->callApi(",
        "      $resourcePath,",
        "      'POST',",
        "      $queryParams,",
        "      $httpBody,",
        "      $headerParams,",
        "      '\\DocuSign\\eSign\\Model\\NewAccountSummary',",
        "      '/v2.1/accounts'",
        "    );",
        "  }",
        "}",
      ].join("\n"),
    });
    // OLD the class name read as POST /DocuSigneSignModelNewAccountSummary, one of 274 PA-15 phantoms on DocuSign PHP.
    expect(routes(model.requests)).toEqual(["POST /v2.1/accounts"]);
  });

  it("docusign ApiClient.php:608: callApi(..., true) goes to the OAuth host, so POST /oauth/token is no operation of the API", async () => {
    const call = (path: string, verb: string, oauth: string) => [
      `    $resourcePath = "${path}";`,
      "    list($response, $statusCode, $httpHeader) = $this->callApi($resourcePath, " + `'${verb}'` + ", $queryParams, $postData, $headers, null, null" + oauth + ");",
    ];
    const model = await readSnippetModel("php", {
      ".swagger-codegen/VERSION": "2.4.21",
      "ApiClient.php": [
        "<?php",
        "class ApiClient {",
        "  public function callApi($resourcePath, $method, $queryParams, $postData, $headerParams, $responseType = null, $endpointPath = null, $oAuth = false) {}",
        "  public function requestJWTUserToken($client_id) {",
        ...call("/oauth/token", "POST", ", true"),
        "  }",
        "  public function listAccounts() {",
        ...call("/v2.1/accounts", "GET", ""),
        "  }",
        "  public function listBrands() {",
        ...call("/v2.1/brands", "GET", ", false"),
        "  }",
        "}",
      ].join("\n"),
    });
    // OLD POST /oauth/token was read as an API operation, 2 of DocuSign PHP's PA-15 phantoms with GET /oauth/userinfo.
    expect(routes(model.requests).sort()).toEqual(["GET /v2.1/accounts", "GET /v2.1/brands"]);
  });

  it("resend-php Email.php: a request object handed to a transport is no request", async () => {
    const model = await readSnippetModel("php", {
      "Email.php": "<?php\nclass Email {\n  public function list(array $options = []) {\n    $payload = Payload::list('emails', $options);\n    $result = $this->transporter->request($payload);\n    return $this->createResource('emails', $result);\n  }\n}\n",
    });
    expect(model.requests).toEqual([]);
  });
});
