// Synthetic programs, written as ProgramFacts, for the value-flow idioms the evaluator must read. Each
// one imitates the shape of a pattern named in understand-readers.md and exemplar-code-reading.md; the
// names are the pattern's, the code is ours (no third-party source is copied).
import type { Expr, ProgramFacts } from "../../../../src/read/facts.js";
import type { SinkRow } from "../../../../src/read/sinks/types.js";
import { assign, classWith, concat, cond, enumOf, fn, fmt, imp, lambda, loopJoin, named, nul, obj, on, param, program, ret, run } from "./build.js";

/** postmark.js: the verb is an enum member, ClientOptions.HttpMethod.GET, handed down two wrappers to axios. */
export function enumVerb(): ProgramFacts {
  const options = on("src/models/client/ClientOptions.ts");
  const http = on("src/client/HttpClient.ts");
  const base = on("src/client/BaseClient.ts");
  const server = on("src/client/ServerClient.ts");
  const httpClient = classWith(
    http.file,
    "AxiosHttpClient",
    [
      (owner) =>
        fn(http.file, "httpRequest", {
          owner,
          line: 9,
          params: ["method", "path", "queryParameters", "body"],
          body: [ret(http.call(http.path("this.client.request"), [obj({ method: param(0, "method"), url: param(1, "path"), params: param(2, "queryParameters"), data: param(3, "body") })], 10))],
        }),
    ],
    { fields: [{ name: "client", type: "AxiosInstance", value: http.call(http.path("axios.create"), [obj({})], 4) }] },
  );
  const baseClient = classWith(
    base.file,
    "BaseClient",
    [
      (owner) =>
        fn(base.file, "processRequestWithoutBody", {
          owner,
          visibility: "private",
          line: 9,
          params: ["method", "path", "queryParameters"],
          body: [ret(base.call(base.path("this.processRequest"), [param(0, "method"), param(1, "path"), param(2, "queryParameters"), nul()], 10))],
        }),
      (owner) =>
        fn(base.file, "processRequestWithBody", {
          owner,
          visibility: "private",
          line: 13,
          params: ["method", "path", "body"],
          body: [ret(base.call(base.path("this.processRequest"), [param(0, "method"), param(1, "path"), nul(), param(2, "body")], 14))],
        }),
      (owner) =>
        fn(base.file, "processRequest", {
          owner,
          visibility: "private",
          line: 17,
          params: ["method", "path", "queryParameters", "body"],
          body: [ret(base.call(base.path("this.httpClient.httpRequest"), [param(0, "method"), param(1, "path"), param(2, "queryParameters"), param(3, "body")], 18))],
        }),
    ],
    { fields: [{ name: "httpClient", value: base.neu("AxiosHttpClient", [], 4) }] },
  );
  const serverClient = classWith(
    server.file,
    "ServerClient",
    [
      (owner) =>
        fn(server.file, "getBounces", {
          owner,
          line: 9,
          params: ["filter"],
          body: [ret(server.call(server.path("this.processRequestWithoutBody"), [server.path("ClientOptions.HttpMethod.GET"), server.lit("/bounces"), param(0, "filter")], 10))],
        }),
      (owner) =>
        fn(server.file, "activateBounce", {
          owner,
          line: 13,
          params: ["id"],
          body: [ret(server.call(server.path("this.processRequestWithBody"), [server.path("ClientOptions.HttpMethod.PUT"), concat(server.lit("/bounces/"), param(0, "id"), server.lit("/activate")), obj({})], 14))],
        }),
    ],
    { bases: ["BaseClient"] },
  );
  return program("ts", {
    classes: [httpClient, baseClient, serverClient],
    enums: [enumOf(options.file, "HttpMethod", { GET: "GET", POST: "POST", PUT: "PUT", DELETE: "DELETE" })],
    imports: [
      imp(http.file, "axios", "axios", "default"),
      imp(http.file, "AxiosInstance", "axios"),
      imp(base.file, "AxiosHttpClient", "./HttpClient"),
      imp(server.file, "BaseClient", "./BaseClient"),
      imp(server.file, "ClientOptions", "../models/client/ClientOptions"),
    ],
  });
}

/** openai-node: getAPIList's verb sits in an options object a lambda returns, inside a helper the package does not define. */
export function optionsCallbackVerb(): ProgramFacts {
  const vs = on("src/resources/vector-stores.ts");
  const lambdaId = `${vs.file}#<lambda>@13`;
  const options = fn(vs.file, "<lambda>", {
    id: lambdaId,
    visibility: "private",
    line: 13,
    params: ["o"],
    body: [ret(obj({ body: vs.v("body", 13), method: vs.lit("post", 13) }, param(0, "o")))],
  });
  const stores = classWith(
    vs.file,
    "VectorStores",
    [
      (owner) =>
        fn(vs.file, "search", {
          owner,
          line: 11,
          params: ["storeId", "body", "options"],
          body: [
            ret(
              vs.call(
                vs.path("this._client.getAPIList"),
                [concat(vs.lit("/vector_stores/", 12), param(0, "storeId"), vs.lit("/search", 12)), vs.v("Page", 12), vs.call(vs.v("resolveResourceRequestOptions", 13), [param(2, "options"), lambda(lambdaId)], 13)],
                12,
              ),
            ),
          ],
        }),
      (owner) =>
        fn(vs.file, "list", {
          owner,
          line: 19,
          params: ["query", "options"],
          body: [ret(vs.call(vs.path("this._client.getAPIList"), [vs.lit("/vector_stores", 20), vs.v("Page", 20), obj({ query: param(0, "query") }, param(1, "options"))], 20))],
        }),
    ],
    { bases: ["APIResource"] },
  );
  return program("ts", {
    fns: [options],
    classes: [stores],
    imports: [imp(vs.file, "APIResource", "../core/resource"), imp(vs.file, "Page", "../core/pagination"), imp(vs.file, "resolveResourceRequestOptions", "../internal/request-options")],
  });
}

/** A helper in another module, reached through an import: the resource calls postJson, which sends with fetch. */
export function helperInAnotherModule(): ProgramFacts {
  const http = on("src/core/http.ts");
  const emb = on("src/resources/embeddings.ts");
  const postJson = fn(http.file, "postJson", {
    line: 4,
    params: ["path", "body"],
    body: [ret(http.call(http.v("fetch", 5), [concat(http.v("BASE_URL", 5), param(0, "path")), obj({ method: http.lit("POST", 5), body: http.call(http.path("JSON.stringify"), [param(1, "body")], 5) })], 5))],
  });
  const embeddings = classWith(emb.file, "Embeddings", [(owner) => fn(emb.file, "create", { owner, line: 7, params: ["body"], body: [ret(emb.call(emb.v("postJson", 8), [emb.lit("/embeddings", 8), param(0, "body")], 8))] })]);
  return program("ts", {
    fns: [postJson],
    classes: [embeddings],
    imports: [imp(emb.file, "postJson", "../core/http.js")],
    constants: { [`${http.file}#BASE_URL`]: http.lit("https://api.example.com/v1", 2) },
  });
}

/** A private wrapper adds a prefix: send(method, path) fetches "/api/v2" + path. */
export function wrapperPrefix(): ProgramFacts {
  const api = on("src/api.ts");
  const client = classWith(api.file, "Api", [
    (owner) =>
      fn(api.file, "send", {
        owner,
        visibility: "private",
        line: 3,
        params: ["method", "path"],
        body: [ret(api.call(api.v("fetch", 4), [concat(api.lit("/api/v2", 4), param(1, "path")), obj({ method: param(0, "method") })], 4))],
      }),
    (owner) => fn(api.file, "listCards", { owner, line: 7, body: [ret(api.call(api.path("this.send"), [api.lit("GET", 8), api.lit("/cards", 8)], 8))] }),
    (owner) => fn(api.file, "deleteCard", { owner, line: 10, params: ["cardId"], body: [ret(api.call(api.path("this.send"), [api.lit("DELETE", 11), concat(api.lit("/cards/", 11), param(0, "cardId"))], 11))] }),
  ]);
  return program("ts", { classes: [client] });
}

/** A base URL held in a field: with a literal default (`options.baseURL ?? "https://..."`), or set only from options. */
export function baseUrlField(withDefault: boolean): ProgramFacts {
  const src = on("src/client.ts");
  const baseUrl = withDefault ? { name: "baseUrl", value: concat(cond(src.f(param(0, "options"), "baseURL", 3), src.lit("https://api.example.com/v1", 3))) } : { name: "baseUrl", value: src.f(param(0, "options"), "baseURL", 3) };
  const client = classWith(
    src.file,
    "Client",
    [
      (owner) =>
        fn(src.file, "getCustomer", {
          owner,
          line: 6,
          params: ["id"],
          body: [ret(src.call(src.v("fetch", 7), [concat(src.path("this.baseUrl", 7), src.lit("/customers/", 7), param(0, "id"))], 7))],
        }),
    ],
    { fields: [baseUrl] },
  );
  return program("ts", { classes: [client] });
}

/** A sink row for the Go standard library, for the language-agnostic tests (the real Go rows are stage S4b's). */
export const GO_TEST_SINKS: readonly SinkRow[] = [
  { id: "go/test.NewRequestWithContext", language: "go", receiver: "^(http|net/http)$", method: "^NewRequestWithContext$", requiresImport: "net/http", verb: { arg: 1 }, url: { arg: 2 }, provenance: "manual" },
];

/** resend-go: inboxPath(id, segments...) joins its variadic segments in a loop; callers pass literals. */
export function variadicPathHelper(): ProgramFacts {
  const client = on("client.go");
  const inboxes = on("inboxes.go");
  const newRequest = classWith(client.file, "Client", [
    (owner) =>
      fn(client.file, "NewRequest", {
        owner,
        selfName: "c",
        line: 10,
        params: ["ctx", "method", "path", "params"],
        body: [assign("req", client.call(client.path("http.NewRequestWithContext"), [param(0, "ctx"), param(1, "method"), param(2, "path"), nul()], 11), 11), ret(client.v("req", 12))],
      }),
  ]);
  const inboxPath = fn(inboxes.file, "inboxPath", {
    visibility: "private",
    line: 3,
    params: ["inboxId", { name: "segments", variadic: true }],
    body: [
      assign("path", concat(inboxes.lit("inboxes/", 4), inboxes.call(inboxes.path("url.PathEscape"), [param(0, "inboxId")], 4)), 4),
      assign("path", loopJoin(inboxes.v("path", 5), inboxes.call(inboxes.path("url.PathEscape"), [inboxes.v("s", 6)], 6), param(1, "segments"), "/"), 5),
      ret(inboxes.v("path", 8)),
    ],
  });
  const service = classWith(
    inboxes.file,
    "InboxesSvcImpl",
    [
      (owner) =>
        fn(inboxes.file, "Get", {
          owner,
          selfName: "s",
          line: 20,
          params: ["ctx", "inboxId"],
          body: [run(inboxes.call(inboxes.path("s.client.NewRequest"), [param(0, "ctx"), inboxes.lit("GET", 21), inboxes.call(inboxes.v("inboxPath", 21), [param(1, "inboxId")], 21), nul()], 21))],
        }),
      (owner) =>
        fn(inboxes.file, "ListDrafts", {
          owner,
          selfName: "s",
          line: 30,
          params: ["ctx", "inboxId"],
          body: [run(inboxes.call(inboxes.path("s.client.NewRequest"), [param(0, "ctx"), inboxes.lit("GET", 31), inboxes.call(inboxes.v("inboxPath", 31), [param(1, "inboxId"), inboxes.lit("drafts", 31)], 31), nul()], 31))],
        }),
      (owner) =>
        fn(inboxes.file, "GetDraft", {
          owner,
          selfName: "s",
          line: 40,
          params: ["ctx", "inboxId", "draftId"],
          body: [run(inboxes.call(inboxes.path("s.client.NewRequest"), [param(0, "ctx"), inboxes.lit("GET", 41), inboxes.call(inboxes.v("inboxPath", 41), [param(1, "inboxId"), inboxes.lit("drafts", 41), param(2, "draftId")], 41), nul()], 41))],
        }),
    ],
    { fields: [{ name: "client", type: "*Client" }] },
  );
  return program("go", {
    fns: [inboxPath],
    classes: [newRequest, service],
    imports: [imp(client.file, "http", "net/http", "*"), imp(inboxes.file, "url", "net/url", "*")],
  });
}

/** A class constant inside a printf format: fetch(sprintf("/v1/%s/%s", Accounts.PATH, id)). */
export function classConstantFormat(): ProgramFacts {
  const src = on("src/accounts.ts");
  const accounts = classWith(
    src.file,
    "Accounts",
    [(owner) => fn(src.file, "get", { owner, line: 5, params: ["id"], body: [ret(src.call(src.v("fetch", 6), [fmt("printf", src.lit("/v1/%s/%s", 6), src.path("Accounts.PATH", 6), param(0, "id"))], 6))] })],
    { constants: { PATH: src.lit("accounts", 2) } },
  );
  return program("ts", { classes: [accounts] });
}

/**
 * A verb from the callee's own signature. ClientBase.process(path, verb = null) sends `verb ?? HttpMethod.Get`
 * (postmark-dotnet's shape); request(path, method = "GET") has the default in the parameter itself.
 */
export function defaultVerb(): ProgramFacts {
  const base = on("src/base.ts");
  const servers = on("src/servers.ts");
  const clientBase = classWith(base.file, "ClientBase", [
    (owner) =>
      fn(base.file, "process", {
        owner,
        visibility: "private",
        line: 4,
        params: ["path", { name: "verb", default: nul() }],
        // method = verb ?? HttpMethod.Get: the operator is recorded (facts.ts cond.short), as the TypeScript frontend writes it.
        body: [assign("method", { ...cond(param(1, "verb"), base.path("HttpMethod.Get", 5)), short: "nullish" } as Expr, 5), ret(base.call(base.v("fetch", 6), [param(0, "path"), obj({ method: base.v("method", 6) })], 6))],
      }),
    (owner) =>
      fn(base.file, "request", {
        owner,
        visibility: "private",
        line: 9,
        params: ["path", { name: "method", default: base.lit("GET", 9) }],
        body: [ret(base.call(base.v("fetch", 10), [param(0, "path"), obj({ method: param(1, "method") })], 10))],
      }),
  ]);
  const serverApi = classWith(
    servers.file,
    "Servers",
    [
      (owner) => fn(servers.file, "get", { owner, line: 4, params: ["id"], body: [ret(servers.call(servers.path("this.process"), [concat(servers.lit("/servers/", 5), param(0, "id"))], 5))] }),
      (owner) => fn(servers.file, "remove", { owner, line: 7, params: ["id"], body: [ret(servers.call(servers.path("this.process"), [concat(servers.lit("/servers/", 8), param(0, "id")), named("verb", servers.path("HttpMethod.Delete", 8))], 8))] }),
      (owner) => fn(servers.file, "list", { owner, line: 10, body: [ret(servers.call(servers.path("this.request"), [servers.lit("/servers", 11)], 11))] }),
      (owner) => fn(servers.file, "create", { owner, line: 13, body: [ret(servers.call(servers.path("this.request"), [servers.lit("/servers", 14), servers.lit("POST", 14)], 14))] }),
    ],
    { bases: ["ClientBase"] },
  );
  return program("ts", {
    classes: [clientBase, serverApi],
    enums: [enumOf(base.file, "HttpMethod", { Get: "GET", Post: "POST", Delete: "DELETE" })],
    imports: [imp(servers.file, "ClientBase", "./base"), imp(servers.file, "HttpMethod", "./base")],
  });
}

/** resend-python: if/else assignments give the path two alternatives (segment_id or audience_id), in the tree-sitter walker's encoding. */
export function branchAlternatives(): ProgramFacts {
  const src = on("resend/contacts/_contacts.py");
  const contacts = classWith(src.file, "Contacts", [
    (owner) =>
      fn(src.file, "list", {
        owner,
        line: 5,
        params: ["audience_id", "segment_id"],
        body: [
          assign("path", fmt("brace", src.lit("/segments/{}/contacts", 7), param(1, "segment_id")), 7, { branch: 1, arm: 0 }),
          assign("path", fmt("brace", src.lit("/audiences/{}/contacts", 9), param(0, "audience_id")), 9, { branch: 1, arm: 1 }),
          ret(src.call(src.v("fetch", 10), [src.v("path", 10)], 10)),
        ],
      }),
  ]);
  return program("ts", { classes: [contacts] });
}

/** A function that calls itself with a longer path: its summary never settles, so the fixpoint ends at the cap. */
export function recursion(): ProgramFacts {
  const src = on("src/walk.ts");
  const walk = fn(src.file, "walk", {
    line: 2,
    params: ["path"],
    body: [run(src.call(src.v("fetch", 3), [param(0, "path"), obj({ method: src.lit("GET", 3) })], 3)), run(src.call(src.v("walk", 4), [concat(param(0, "path"), src.lit("/next", 4))], 4))],
  });
  return program("ts", { fns: [walk] });
}

/** postmark-gem: options.delete(:inbound) on a hash, in a package that defines exactly one `delete` method. */
export function receiverNeverUnique(): ProgramFacts {
  const http = on("lib/postmark/http_client.rb");
  const api = on("lib/postmark/api_client.rb");
  const httpClient = classWith(http.file, "HttpClient", [(owner) => fn(http.file, "delete", { owner, line: 5, params: ["path"], body: [ret(http.call(http.v("fetch", 6), [param(0, "path"), obj({ method: http.lit("DELETE", 6) })], 6))] })]);
  const configure = fn(api.file, "configure", { line: 3, params: ["options"], body: [run(api.call(api.f(param(0, "options"), "delete", 4), [api.lit("inbound", 4)], 4))] });
  return program("ts", { fns: [configure], classes: [httpClient] });
}
