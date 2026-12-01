import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ClassIR, FnIR, ProgramFacts } from "../src/read/facts.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import type { RequestFact, SdkModel } from "../src/read/model.js";
import { fixtureFiles, readSnippet, readSnippetModel, type SnippetFiles } from "./helpers/read.js";

// C# on the tree-sitter walker (maps/csharp.ts) and the C# sink rows (sinks/csharp.ts), read through the one
// reader. Fixtures under test/fixtures/read/csharp are excerpts of public SDKs at a pinned commit; the
// inline snippets are library idioms no tuning source shows in a short excerpt.

const FIXTURES = join(import.meta.dirname, "fixtures", "read", "csharp");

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

async function lowerSnippet(files: SnippetFiles): Promise<ProgramFacts> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-cs-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    const sources = listSourceFiles(dir, { languages: ["csharp"] }).files.filter((file) => file.language === "csharp");
    const lowered = await lowerTree("csharp", sources);
    expect(lowered.grammarMissing).toBeUndefined();
    return lowered.facts;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fn(facts: ProgramFacts, id: string): FnIR {
  const found = facts.fns.find((entry) => entry.id === id);
  if (!found) throw new Error(`no function ${id}; have ${facts.fns.map((entry) => entry.id).join(", ")}`);
  return found;
}

function cls(facts: ProgramFacts, name: string): ClassIR {
  const found = facts.classes.find((entry) => entry.name === name);
  if (!found) throw new Error(`no class ${name}; have ${facts.classes.map((entry) => entry.id).join(", ")}`);
  return found;
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, entry: unknown) => (key === "at" ? undefined : entry))) as T;
}

describe("C# fixtures from public SDKs", () => {
  it("resend-dotnet: new HttpRequestMessage(HttpMethod.X, path) sent by _http.SendAsync, a partial class over two files", async () => {
    const facts = await readSnippet("csharp", fixtureFiles(join(FIXTURES, "resend")));
    expect(routes(facts)).toEqual(["GET /emails/{emailId}", "GET /topics"]);
    const retrieve = factFor(facts, "GET /emails/{emailId}");
    expect(retrieve.impl).toBe("ResendClient.EmailRetrieveAsync");
    expect(retrieve.binding?.holes).toEqual([{ index: 0, name: "emailId" }]);
    expect(lastRule(retrieve)).toBe("csharp/HttpClient.SendAsync");
    expect(retrieve.provenance.verb).toBe("summary");
    expect(retrieve.site.file).toBe("ResendClient.cs");
    // The `if (query != null) url = QueryHelpers.AddQueryString(baseUrl, qs)` arm keeps "/topics" as an alternative.
    expect(factFor(facts, "GET /topics").impl).toBe("ResendClient.TopicListAsync");
  });

  it("resend-dotnet: the two partial declarations are one ClassIR with the fields, the constructor and every method", async () => {
    const lowered = await lowerSnippet(fixtureFiles(join(FIXTURES, "resend")));
    const client = lowered.classes.filter((entry) => entry.name === "ResendClient");
    expect(client).toHaveLength(1);
    expect(client[0]!.fields.map((field) => field.name).sort()).toEqual(["_http", "_throw"]);
    expect(client[0]!.fields.find((field) => field.name === "_http")?.type).toBe("HttpClient");
    expect(client[0]!.methods.map((id) => id.split("#")[1]).sort()).toEqual(["Resend.ResendClient.<init>", "Resend.ResendClient.EmailRetrieveAsync", "Resend.ResendClient.Execute", "Resend.ResendClient.TopicListAsync"]);
    // The constructor's `_http = httpClient` is an assignment to the field.
    expect(fn(lowered, "ResendClient.cs#Resend.ResendClient.<init>").assigns.map((assign) => assign.target)).toContain("self._http");
  });

  it("a WebRequest client (the jotform-api-csharp style, written for the test): WebRequest.Create(url), req.Method = method, req.GetResponse()", async () => {
    const facts = await readSnippet("csharp", fixtureFiles(join(FIXTURES, "webrequest")));
    expect(routes(facts)).toEqual(["DELETE /v1/widget/{widgetID}/hooks/{hookID}", "GET /v1/account", "GET /v1/widget/{widgetID}"]);
    const fact = factFor(facts, "GET /v1/widget/{widgetID}");
    expect(lastRule(fact)).toBe("csharp/WebRequest.GetResponse");
    expect(fact.impl).toBe("ApiClient.getWidget");
    expect(fact.binding?.holes).toEqual([{ index: 0, name: "widgetID" }]);
  });

  it("brevo-csharp: new RestRequest(path, method) sent by RestClient.Execute, with Method.GET from RestSharp", async () => {
    const facts = await readSnippet("csharp", fixtureFiles(join(FIXTURES, "brevo")));
    // swagger-codegen writes "./account": a dot segment of a relative reference, the same path as /account.
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /account"]);
    expect(lastRule(facts[0]!)).toBe("csharp/RestSharp.Execute");
    expect(facts[0]!.impl).toBe("AccountApi.GetAccountWithHttpInfo");
  });

  it("brevo-csharp: with the swagger-codegen marker, the runtime row reads ApiClient.CallApi(path, Method)", async () => {
    const facts = await readSnippet("csharp", { ...fixtureFiles(join(FIXTURES, "brevo")), ".swagger-codegen/VERSION": "2.4.9\n" });
    expect(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /account"]);
    expect(lastRule(facts[0]!)).toBe("csharp/openapi-generator.ApiClient.CallApi");
  });

  it("ory client-dotnet (openapi-generator generichost): a UriBuilder's Path and the request's Method set after construction", async () => {
    const facts = await readSnippet("csharp", fixtureFiles(join(FIXTURES, "ory")));
    expect(routes(facts)).toEqual(["DELETE /v2alpha1/admin/importedApiKeys/{key_id}"]);
    expect(lastRule(facts[0]!)).toBe("csharp/HttpClient.SendAsync");
    expect(facts[0]!.impl).toBe("ApiKeysApi.AdminDeleteImportedApiKeyAsync");
  });

  it("weaviate csharp-client: _httpClient.GetAsync and PostAsJsonAsync with paths from a static endpoints class", async () => {
    const facts = await readSnippet("csharp", fixtureFiles(join(FIXTURES, "weaviate")));
    expect(routes(facts)).toEqual(["GET /aliases", "GET /aliases/{aliasName}", "POST /aliases"]);
    expect(lastRule(factFor(facts, "POST /aliases"))).toBe("csharp/HttpClient.PostAsJsonAsync");
    expect(lastRule(factFor(facts, "GET /aliases/{aliasName}"))).toBe("csharp/HttpClient.GetAsync");
    expect(factFor(facts, "GET /aliases/{aliasName}").binding?.holes).toEqual([{ index: 0, name: "aliasName" }]);
  });
});

const CLIENT = (body: string, usings = "using System.Net.Http;"): SnippetFiles => ({
  "Client.cs": `${usings}
namespace Acme.Api
{
    public class Client
    {
        private readonly HttpClient _http;
        public Client(HttpClient http) { _http = http; }
${body}
    }
}
`,
});

describe("C# library idioms", () => {
  it("an object initializer: new HttpRequestMessage { Method = HttpMethod.Put, RequestUri = new Uri(url) }", async () => {
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        public Task<HttpResponseMessage> Update(string id)
        {
            var url = "/v1/items/" + id;
            var request = new HttpRequestMessage { Method = HttpMethod.Put, RequestUri = new Uri(url) };
            return _http.SendAsync(request);
        }`),
    );
    expect(routes(facts)).toEqual(["PUT /v1/items/{id}"]);
    expect(facts[0]!.provenance).toEqual({ verb: "local", path: "local" });
  });

  it("the HttpClient verb helpers: GetAsync, GetStringAsync, GetFromJsonAsync, PostAsync, DeleteAsync, PatchAsJsonAsync", async () => {
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        public Task<HttpResponseMessage> A(string id) => _http.GetAsync($"/v1/a/{id}");
        public Task<string> B() => _http.GetStringAsync("/v1/b");
        public Task<Item> C(int id) => _http.GetFromJsonAsync<Item>($"/v1/c/{id:D}");
        public Task<HttpResponseMessage> D(HttpContent body) => _http.PostAsync("/v1/d", body);
        public Task<HttpResponseMessage> E(string id) => _http.DeleteAsync(string.Format("/v1/e/{0}", id));
        public Task<HttpResponseMessage> F(string id, Item item) => _http.PatchAsJsonAsync(String.Concat("/v1/f/", id), item);`),
    );
    expect(routes(facts)).toEqual(["DELETE /v1/e/{id}", "GET /v1/a/{id}", "GET /v1/b", "GET /v1/c/{id}", "PATCH /v1/f/{id}", "POST /v1/d"]);
    expect(lastRule(factFor(facts, "GET /v1/c/{id}"))).toBe("csharp/HttpClient.GetFromJsonAsync");
    expect(factFor(facts, "GET /v1/b").provenance).toEqual({ verb: "constant", path: "literal" });
  });

  it('new HttpMethod("PATCH"), and verbatim, raw and $@ strings', async () => {
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        public Task<HttpResponseMessage> A(string id) => _http.SendAsync(new HttpRequestMessage(new HttpMethod("PATCH"), @"/v1/a/" + id));
        public Task<HttpResponseMessage> B() => _http.SendAsync(new HttpRequestMessage(HttpMethod.Get, """/v1/b"""));
        public Task<HttpResponseMessage> C(string id) => _http.SendAsync(new HttpRequestMessage(HttpMethod.Head, $@"/v1/c/{id}"));`),
    );
    expect(routes(facts)).toEqual(["GET /v1/b", "HEAD /v1/c/{id}", "PATCH /v1/a/{id}"]);
  });

  it("RestSharp: new RestRequest(resource, Method.Post) sent by ExecuteAsync, and the GetAsync(request) extension", async () => {
    const facts = await readSnippet("csharp", {
      "Contacts.cs": `using RestSharp;
namespace Acme
{
    public class Contacts
    {
        private readonly RestClient _client;
        public Contacts(RestClient client) { _client = client; }
        public Task<RestResponse> Create(Contact contact)
        {
            var request = new RestRequest("contacts", Method.Post);
            request.AddJsonBody(contact);
            return _client.ExecuteAsync(request);
        }
        public Task<Contact> Get(string id)
        {
            var request = new RestRequest("contacts/{id}");
            request.AddUrlSegment("id", id);
            return _client.GetAsync<Contact>(request);
        }
    }
}
`,
    });
    expect(routes(facts)).toEqual(["GET /contacts/{id}", "POST /contacts"]);
    expect(lastRule(factFor(facts, "POST /contacts"))).toBe("csharp/RestSharp.ExecuteAsync");
    expect(lastRule(factFor(facts, "GET /contacts/{id}"))).toBe("csharp/RestSharp.GetAsync");
  });

  it("openapi-generator: this.Client.Get<T>(path, options, configuration) and this.AsynchronousClient.DeleteAsync<T>", async () => {
    const facts = await readSnippet("csharp", {
      ".openapi-generator/VERSION": "7.7.0\n",
      "src/Acme/Api/PetsApi.cs": `namespace Acme.Api
{
    public partial class PetsApi
    {
        public Acme.Client.ISynchronousClient Client { get; set; }
        public Acme.Client.IAsynchronousClient AsynchronousClient { get; set; }
        public ApiResponse<Pet> GetPetWithHttpInfo(long petId)
        {
            RequestOptions localVarRequestOptions = new RequestOptions();
            localVarRequestOptions.PathParameters.Add("petId", ClientUtils.ParameterToString(petId));
            var localVarResponse = this.Client.Get<Pet>("/pets/{petId}", localVarRequestOptions, this.Configuration);
            return localVarResponse;
        }
        public async Task<ApiResponse<object>> DeletePetWithHttpInfoAsync(long petId, CancellationToken cancellationToken = default)
        {
            RequestOptions localVarRequestOptions = new RequestOptions();
            var localVarResponse = await this.AsynchronousClient.DeleteAsync<object>("/pets/{petId}", localVarRequestOptions, this.Configuration, cancellationToken).ConfigureAwait(false);
            return localVarResponse;
        }
    }
}
`,
    });
    expect(routes(facts)).toEqual(["DELETE /pets/{petId}", "GET /pets/{petId}"]);
    expect(lastRule(factFor(facts, "GET /pets/{petId}"))).toBe("csharp/openapi-generator.Client.Get");
    expect(lastRule(factFor(facts, "DELETE /pets/{petId}"))).toBe("csharp/openapi-generator.AsynchronousClient.DeleteAsync");
  });

  it("a switch statement on the caller's verb: each section is one arm, guarded by its labels", async () => {
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        private Task<HttpResponseMessage> Send(string verb, string path)
        {
            switch (verb)
            {
                case "GET":
                case "HEAD":
                    return _http.GetAsync(path);
                case "DELETE":
                    return _http.DeleteAsync(path);
                default:
                    return _http.PostAsync(path, null);
            }
        }
        public Task<HttpResponseMessage> List() => Send("GET", "/v1/items");
        public Task<HttpResponseMessage> Remove(string id) => Send("DELETE", "/v1/items/" + id);`),
    );
    expect(routes(facts)).toEqual(["DELETE /v1/items/{id}", "GET /v1/items"]);
  });

  it("if/else and try/catch: each arm's path is an alternative; a switch expression's arms are alternative verbs", async () => {
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        public async Task<HttpResponseMessage> Find(string id, bool archived)
        {
            string path;
            if (archived) { path = "/v1/archive/" + id; } else { path = "/v1/items/" + id; }
            try
            {
                return await _http.SendAsync(new HttpRequestMessage(HttpMethod.Get, path));
            }
            catch (HttpRequestException)
            {
                throw;
            }
        }
        public Task<HttpResponseMessage> Touch(string id, Kind kind)
        {
            var verb = kind switch { Kind.Remove => HttpMethod.Delete, _ => HttpMethod.Put };
            return _http.SendAsync(new HttpRequestMessage(verb, "/v1/marks/" + id));
        }`),
    );
    expect(routes(facts)).toEqual(["DELETE /v1/marks/{id}", "GET /v1/archive/{id}", "GET /v1/items/{id}", "PUT /v1/marks/{id}"]);
  });

  it("a verb and a path that both vary with one condition are unread, never crossed", async () => {
    const model = await readSnippetModel(
      "csharp",
      CLIENT(`
        public Task<HttpResponseMessage> Find(string id, bool archived, Kind kind)
        {
            string path;
            if (archived) { path = "/v1/archive/" + id; } else { path = "/v1/items/" + id; }
            var verb = kind switch { Kind.Remove => HttpMethod.Delete, _ => HttpMethod.Get };
            return _http.SendAsync(new HttpRequestMessage(verb, path));
        }`),
    );
    expect(model.requests).toEqual([]);
    expect(model.unread.map((site) => site.reason)).toEqual(["verb-unknown"]);
  });

  it("a foreach that appends segments is a loopJoin; a params array is variadic", async () => {
    const lowered = await lowerSnippet(
      CLIENT(`
        private static string Join(params string[] parts)
        {
            var path = "/v1";
            foreach (var part in parts) { path += "/" + part; }
            return path;
        }`),
    );
    const joined = fn(lowered, "Client.cs#Acme.Api.Client.Join");
    expect(joined.params.map((param) => ({ name: param.name, variadic: param.variadic }))).toEqual([{ name: "parts", variadic: true }]);
    expect(plain(joined.assigns.find((assign) => assign.value.k === "loopJoin")?.value)).toEqual({ k: "loopJoin", seed: { k: "var", name: "path" }, each: { k: "var", name: "part" }, over: { k: "param", index: 0, name: "parts" }, sep: "/" });
  });

  it("a primary constructor's parameter is a typed field, and a getter property is a ClassIR getter its methods read", async () => {
    const source = `using System.Net.Http;
namespace Acme;
public class Client(HttpClient http)
{
    private string Base => "/v2";
    public string Version { get { return "2024-01"; } }
    public Task<HttpResponseMessage> List() => http.GetAsync(Base + "/items");
}
`;
    expect(routes(await readSnippet("csharp", { "Client.cs": source }))).toEqual(["GET /v2/items"]);
    const client = cls(await lowerSnippet({ "Client.cs": source }), "Client");
    expect(client.fields).toEqual([{ name: "http", type: "HttpClient" }]);
    expect(plain(client.getters)).toEqual([
      { name: "Base", returns: [{ k: "lit", v: "/v2" }] },
      { name: "Version", returns: [{ k: "lit", v: "2024-01" }] },
    ]);
  });

  it("a getter of a base class read by a bare name in a subclass method (contentful.net EnvironmentsBase)", async () => {
    const facts = await readSnippet("csharp", {
      "Base.cs": `using System.Net.Http;
namespace Acme;
public abstract class ClientBase
{
    protected HttpClient _httpClient;
    internal string EnvironmentsBase => "environments/master/";
}
`,
      "Client.cs": `namespace Acme;
public class Client : ClientBase
{
    public Task<HttpResponseMessage> Assets(string space) => _httpClient.GetAsync($"/spaces/{space}/{EnvironmentsBase}assets");
}
`,
    });
    expect(routes(facts)).toEqual(["GET /spaces/{space}/environments/master/assets"]);
  });

  it("using directives are imports: a namespace binds no name, an alias binds its name", async () => {
    const lowered = await lowerSnippet({
      "A.cs": `global using RestSharp;
using System.Net.Http;
using static System.Math;
using Json = System.Text.Json;
namespace Acme { public class A { } }
`,
    });
    expect(lowered.imports.map(({ local, from, imported }) => ({ local, from, imported }))).toEqual([
      { local: "*", from: "RestSharp", imported: "*" },
      { local: "*", from: "System.Net.Http", imported: "*" },
      { local: "*", from: "System.Math", imported: "*" },
      { local: "Json", from: "System.Text.Json", imported: "*" },
    ]);
  });

  it("an interface keeps its body-less members with their attributes (Refit)", async () => {
    const lowered = await lowerSnippet({
      "IUsers.cs": `using Refit;
namespace Acme
{
    public interface IUsers
    {
        [Get("/users/{id}")]
        Task<User> GetUser(string id);

        [Post("/users")]
        Task<User> CreateUser([Body] User user);
    }
}
`,
    });
    const get = fn(lowered, "IUsers.cs#Acme.IUsers.GetUser");
    expect(plain(get.annotations)).toEqual([{ name: "Get", args: [{ value: { k: "lit", v: "/users/{id}" } }] }]);
    expect(get.visibility).toBe("public");
    expect(fn(lowered, "IUsers.cs#Acme.IUsers.CreateUser").params[0]?.name).toBe("user");
  });

  it("an ASP.NET controller's routing attributes are no request the SDK sends", async () => {
    const facts = await readSnippet("csharp", {
      "UsersController.cs": `using Microsoft.AspNetCore.Mvc;
namespace Acme.Server
{
    [ApiController]
    [Route("api/[controller]")]
    public class UsersController : ControllerBase
    {
        [HttpGet("{id}")]
        public IActionResult Get(string id) => Ok(id);

        [HttpPost]
        public IActionResult Create(User user) => Ok(user);
    }
}
`,
    });
    expect(facts).toEqual([]);
  });

  it("a call whose only evidence is its name gives an unread name-guess-only site and no fact", async () => {
    const model: SdkModel = await readSnippetModel(
      "csharp",
      CLIENT(`
        private readonly Transport _inner;
        public Task<User> GetUser(string id) => _inner.Get("/users/" + id);`),
    );
    expect(model.requests).toEqual([]);
    expect(model.unread.map((site) => site.reason)).toEqual(["name-guess-only"]);
  });

  it("an overloaded self-call binds the overload whose parameters fit the arguments (jotform-api-csharp)", async () => {
    // Before arity resolution, Write(id, body) bound the first Send by name and read GET /form/{id}.
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        private Task<HttpResponseMessage> Send(string path) => _http.GetAsync(path);
        private Task<HttpResponseMessage> Send(string path, HttpContent body) => _http.PutAsync(path, body);
        public Task<HttpResponseMessage> Read(string id) => Send("/v1/form/" + id);
        public Task<HttpResponseMessage> Write(string id, HttpContent body) => Send("/form/" + id, body);`),
    );
    expect(routes(facts)).toEqual(["GET /v1/form/{id}", "PUT /form/{id}"]);
  });
});

describe("C# judgment through the landing B lever", () => {
  it("a C# source read by the tree-sitter frontend is judged, never unsupported-language", async () => {
    // judge.ts read src/lang.ts alone, where C# has no frontend yet, so every C# read abstained.
    const model = await readSnippetModel("csharp", CLIENT(`
        public Task<HttpResponseMessage> A(string id) => _http.GetAsync("/v1/a/" + id);
        public Task<HttpResponseMessage> B() => _http.DeleteAsync("/v1/b");`));
    expect(model.abstain?.code).not.toBe("unsupported-language");
    expect(model.abstain).toBeUndefined();
  });
});

describe("C# URI helpers", () => {
  it("new Uri(baseUri, relative) puts the base first; TrimStart('/') and QueryHelpers.AddQueryString keep the path", async () => {
    // postmark-dotnet: baseUri + apiPath.TrimStart('/'); checkout-sdk-net: new Uri(base, rel); resend-dotnet: AddQueryString.
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        private readonly Uri _base = new Uri("https://api.example.com/");
        public Task<HttpResponseMessage> A(string id) => _http.GetAsync(new Uri(_base, "v1/a/" + id));
        public Task<HttpResponseMessage> B() => _http.DeleteAsync("/v1/" + "/b".TrimStart('/'));
        public Task<HttpResponseMessage> C(string q) => _http.GetAsync(QueryHelpers.AddQueryString("/v1/c", "q", q));`),
    );
    expect(routes(facts)).toEqual(["DELETE /v1/b", "GET /v1/a/{id}", "GET /v1/c"]);
  });
});

describe("C# constructors", () => {
  it("a package class's '<init>' constructor runs for `new`, picked by its arguments (EasyPost Method)", async () => {
    // Before, the evaluator knew no '<init>' constructor, so m.Verb was unknown and the site verb-unknown.
    const facts = await readSnippet("csharp", {
      ...CLIENT(`
        public Task<HttpResponseMessage> Get(string id)
        {
            var m = new Method(HttpMethod.Get);
            return _http.SendAsync(new HttpRequestMessage(m.Verb, "/v1/a/" + id));
        }`),
      "Method.cs": `using System.Net.Http;
namespace Acme.Api
{
    public class Method
    {
        public HttpMethod Verb;
        public Method() { Verb = HttpMethod.Post; }
        public Method(HttpMethod verb) { Verb = verb; }
    }
}
`,
    });
    expect(routes(facts)).toEqual(["GET /v1/a/{id}"]);
  });
});

describe("C# lowering limits", () => {
  it("a 5,000-line generated file is lowered without a stack overflow", async () => {
    const methods: string[] = [];
    for (let index = 0; index < 1000; index++) {
      methods.push(`        public Task<HttpResponseMessage> Op${index}(string id)
        {
            var path = "/v1/op${index}/" + id;
            return _http.SendAsync(new HttpRequestMessage(HttpMethod.Get, path));
        }`);
    }
    const files = CLIENT(methods.join("\n"));
    expect(files["Client.cs"]!.split("\n").length).toBeGreaterThan(5000);
    const facts = await readSnippet("csharp", files);
    expect(facts).toHaveLength(1000);
    expect(factFor(facts, "GET /v1/op999/{id}").impl).toBe("Client.Op999");
  });

  it("deep nesting: 400 nested ifs and a 3,000-term concatenation", async () => {
    let body = `return _http.GetAsync("/v1/deep");`;
    for (let index = 0; index < 400; index++) body = `if (flag${index}) { ${body} }`;
    const terms = Array.from({ length: 3000 }, (_, index) => `"s${index}"`).join(" + ");
    const facts = await readSnippet(
      "csharp",
      CLIENT(`
        public Task<HttpResponseMessage> Deep()
        {
            ${body}
            return null;
        }
        public string Long() => ${terms};`),
    );
    expect(routes(facts)).toEqual(["GET /v1/deep"]);
  });

  it("statements with no rule of their own lower without an error entry", async () => {
    const lowered = await lowerSnippet(
      CLIENT(`
        public async IAsyncEnumerable<int> Stream()
        {
            await foreach (var item in Source()) { yield return item; }
            checked { var x = 1; }
            unsafe { }
            goto done;
            done: ;
        }
        public static Client operator +(Client a, Client b) => a;
        public int this[int index] => index;
        public event EventHandler Changed;
        ~Client() { }`),
    );
    expect(lowered.errors).toEqual([]);
  });
});
