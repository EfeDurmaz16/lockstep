// Sink rows for PHP: Guzzle (request, the verb helpers and send of a PSR-7 Request, each with its Async
// form), PSR-18 sendRequest, Symfony HttpClient request, the cURL handle (curl_exec, whose options the PHP
// map writes as keys of the handle) and the request runtimes of generated SDKs: Fern's RawClient
// sendRequest, Swagger Codegen and openapi-generator callApi, and Speakeasy's Guzzle client. Each row is a
// reviewed statement about one known function; a verb named here is the library's API, never a guess
// from an identifier (design 3.3). openapi-generator's current PHP template sends through Guzzle
// `$this->client->send($request)` and needs no row of its own.
//
// Not a row: file_get_contents with a stream context. Its verb is the context's http.method only when the
// third argument is given, and a row cannot ask for that; without it every file read would be a request.
import type { GeneratorId } from "../inputs.js";
import { OPTIONS_VERB_NAMES, type SinkRow, type ValueSource } from "./types.js";

const rows: SinkRow[] = [];

function row(entry: Omit<SinkRow, "language" | "provenance">): void {
  rows.push({ ...entry, language: "php", provenance: "manual" });
}

/** Imports as the PHP map writes them: the namespace with `/` (use GuzzleHttp\Client gives "GuzzleHttp"). */
const GUZZLE = "GuzzleHttp";
const PSR18 = "Psr/Http/Client";
const SYMFONY_CONTRACTS = "Symfony/Contracts/HttpClient";
const SYMFONY_COMPONENT = "Symfony/Component/HttpClient";

/**
 * A Guzzle client by its declared class (Client, ClientInterface, GuzzleClient: a typed property, a typed
 * parameter, or the parameter type the PHP map gives a field the constructor stores) or by the names `$client`,
 * `$guzzle` and `$guzzleClient`. The file must import GuzzleHttp. Not `$http` or `$httpClient` by name alone:
 * firecrawl-php's `$this->http` is its own FirecrawlHttpClient, whose post() is the package's code.
 * Known gap: a package's own class held in `$client` inside a file that imports GuzzleHttp would bind here
 * (change request: no sink row for a receiver whose class is the package's own).
 */
const GUZZLE_CLIENT = "^(client|guzzle|guzzleClient|Client|ClientInterface|GuzzleClient)$";

/** Guzzle request options: the query and the body keys of the options array (docs.guzzlephp.org request-options). */
const guzzleQuery = (arg: number): ValueSource => ({ option: { arg, key: "query" } });
const guzzleBody = (arg: number): ValueSource => ({ option: { arg, key: "json" } });

// $client->request('GET', $uri, $options), requestAsync: GuzzleHttp\ClientInterface.
row({ id: "php/guzzle.request", receiver: GUZZLE_CLIENT, method: "request|requestAsync", requiresImport: GUZZLE, verb: { arg: 0 }, url: { arg: 1 }, query: guzzleQuery(2), body: guzzleBody(2) });

// $client->get($uri, $options) and the other magic verb methods of GuzzleHttp\Client, with their Async forms.
const VERBS: Readonly<Record<string, string>> = OPTIONS_VERB_NAMES;
const verbNames: Record<string, string> = {};
for (const [name, verb] of Object.entries(VERBS)) {
  verbNames[name] = verb;
  verbNames[`${name}Async`] = verb;
}
row({ id: "php/guzzle.verb", receiver: GUZZLE_CLIENT, method: Object.keys(verbNames).join("|"), requiresImport: GUZZLE, verb: { name: verbNames }, url: { arg: 0 }, query: guzzleQuery(1), body: guzzleBody(1) });

// $client->send(new Request('GET', $url, $headers, $body), $options), sendAsync: the PSR-7 request's constructor arguments.
row({ id: "php/guzzle.send", receiver: GUZZLE_CLIENT, method: "send|sendAsync", requiresImport: GUZZLE, verb: { receiverCtor: 0 }, url: { receiverCtor: 1 }, body: { receiverCtor: 3 } });

// PSR-18: $client->sendRequest($request) with a PSR-7 Request built in the package.
for (const [scope, requiresImport] of [["psr18", PSR18], ["guzzle", GUZZLE]] as const) {
  row({ id: `php/${scope}.sendRequest`, receiver: GUZZLE_CLIENT, method: "sendRequest", requiresImport, verb: { receiverCtor: 0 }, url: { receiverCtor: 1 }, body: { receiverCtor: 3 } });
}

// Symfony HttpClient: $client->request('POST', $url, ['query' => ..., 'json' => ...]).
for (const [scope, requiresImport] of [["contracts", SYMFONY_CONTRACTS], ["component", SYMFONY_COMPONENT]] as const) {
  row({ id: `php/symfony-${scope}.request`, receiver: "^(client|httpClient|HttpClientInterface)$", method: "request", requiresImport, verb: { arg: 0 }, url: { arg: 1 }, query: { option: { arg: 2, key: "query" } }, body: { option: { arg: 2, key: "json" } } });
}

// cURL: curl_exec($ch) sends what the handle holds. The PHP map writes curl_setopt($ch, CURLOPT_URL, $u)
// as ch.CURLOPT_URL = $u and a method option as ch.CURLOPT_CUSTOMREQUEST; with none set, libcurl sends GET.
row({ id: "php/curl.exec", callee: "curl_exec", verb: { option: { arg: 0, key: "CURLOPT_CUSTOMREQUEST", default: "GET" } }, url: { option: { arg: 0, key: "CURLOPT_URL" } }, body: { option: { arg: 0, key: "CURLOPT_POSTFIELDS" } } });

// Fern PHP: $this->client->sendRequest(new JsonApiRequest(baseUrl: ..., path: "account", method: HttpMethod::GET, query: $query, body: $request)).
row({ id: "php/fern.sendRequest", receiver: "^(client|RawClient)$", method: "sendRequest", generator: "fern", verb: { option: { arg: 0, key: "method" } }, url: { option: { arg: 0, key: "path" } }, query: { option: { arg: 0, key: "query" } }, body: { option: { arg: 0, key: "body" } } });

// Swagger Codegen 2 PHP (DocuSign) and openapi-generator's older PHP template:
// $this->apiClient->callApi($resourcePath, 'POST', $queryParams, $httpBody, $headerParams, $responseType, $endpointPath);
// Swagger Codegen 1 (dwolla-swagger-php) spells it callAPI($resourcePath, $method, $queryParams, $httpBody, $headerParams).
// DocuSign's ApiClient passes an eighth argument, $oAuth = true, for its token and userinfo helpers: the call goes
// to the OAuth host (account-d.docusign.com), not the eSignature API.
for (const generator of ["swagger-codegen", "openapi-generator"] as const satisfies readonly GeneratorId[]) {
  row({ id: `php/${generator}.callApi`, receiver: "^(apiClient|ApiClient)$", method: "callApi|callAPI", generator, verb: { arg: 1 }, url: { arg: 0 }, query: { arg: 2 }, body: { arg: 3 }, authHostArg: 7 });
}

// Speakeasy PHP: $this->sdkConfiguration->client->send($httpRequest, $httpOptions) after
// $httpRequest = new \GuzzleHttp\Psr7\Request('GET', $url). Its files name Guzzle by its full name, with no
// `use`, so the generic Guzzle row (which needs the import) does not apply.
// Speakeasy PHP before 2024 (shippo-php-sdk): $this->sdkConfiguration->securityClient->request('GET', $url, $options),
// a Guzzle ClientInterface the SDK configuration holds.
row({ id: "php/speakeasy.request", receiver: "^(securityClient|defaultClient|client)$", method: "request", generator: "speakeasy", verb: { arg: 0 }, url: { arg: 1 }, query: guzzleQuery(2), body: guzzleBody(2) });
row({ id: "php/speakeasy.send", receiver: "^client$", method: "send", generator: "speakeasy", verb: { receiverCtor: 0 }, url: { receiverCtor: 1 }, body: { receiverCtor: 3 } });

/** The PHP sink rows, SDK runtimes before the libraries they wrap: the first row that binds wins. */
export const PHP_SINKS: readonly SinkRow[] = [...rows.filter((entry) => entry.generator !== undefined), ...rows.filter((entry) => entry.generator === undefined)];
