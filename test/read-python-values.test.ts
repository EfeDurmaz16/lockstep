import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSdk } from "../src/read/index.js";
import { judgedRequests, type RequestFact } from "../src/read/model.js";
import { readSnippet, readSnippetModel } from "./helpers/read.js";

// Value flow the Python frontend and the evaluator read with the old Python reader off: request objects
// built by a constructor and sent by their own method, module constants reached through `import pkg`,
// environment defaults, dict lookups, urllib request objects, transports that branch on the caller's verb,
// tuple unpacking and keyword spreads. Nothing here runs python3.

function shapes(facts: readonly RequestFact[]): string[] {
  return [...new Set(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`))].sort();
}

describe("Python request objects and module state", () => {
  it("reads resend's Request(path=..., verb=...).perform_with_content() chain to requests.request", async () => {
    // Request.__init__ stores path and verb; perform builds f"{resend.api_url}{self.path}" from a module constant
    // read through `import resend`, whose value is an os.environ.get default; make_request hands
    // {"method": self.verb, "url": url} to the module's default client (a RequestsClient() constant, through
    // cast) as **kwargs. Contacts.update reads its path parts with params.get; Emails.cancel indexes Request
    // with a private type name.
    const { model } = await readSdk(join(import.meta.dirname, "fixtures", "read", "python", "resend"), { languages: ["python"], legacy: "off" });
    expect(shapes(judgedRequests(model))).toEqual([
      "GET /audiences/{audience_id}/contacts",
      "GET /contacts",
      "GET /segments/{segment_id}/contacts",
      "PATCH /audiences/{audience_id}/contacts/{email}",
      "PATCH /contacts/{email}",
      "POST /emails/{email_id}/cancel",
    ]);
    const list = model.requests.find((fact) => fact.pathTemplate === "/segments/{segment_id}/contacts")!;
    expect(list.site.file).toBe("resend/http_client_requests.py");
    expect(list.via.map((step) => step.symbol)).toContain("Request.perform_with_content");
  });
});

describe("urllib request objects and transports that branch on the caller's verb", () => {
  const client = `import urllib.request, urllib.parse

class Client:
    DEFAULT_BASE_URL = 'https://api.example.test/'
    __apiVersion = 'v1'

    def __init__(self, apiKey='', baseUrl=DEFAULT_BASE_URL):
        self.__apiKey = apiKey
        self.__baseUrl = baseUrl

    def fetch_url(self, url, params=None, method=None):
        url = self.__baseUrl + self.__apiVersion + url
        headers = {'apiKey': self.__apiKey}
        if (method == 'GET'):
            req = urllib.request.Request(url, headers=headers, data=None)
        elif (method == 'POST'):
            data = urllib.parse.urlencode(params).encode('utf-8')
            req = urllib.request.Request(url, headers=headers, data=data)
        elif (method == 'DELETE'):
            req = urllib.request.Request(url, headers=headers, data=None)
            req.get_method = lambda: 'DELETE'
        elif (method == 'PUT'):
            req = urllib.request.Request(url, headers=headers, data=params)
            req.get_method = lambda: 'PUT'
        return urllib.request.urlopen(req)

    def get_user(self):
        return self.fetch_url('/user', method='GET')

    def create_form(self, form):
        return self.fetch_url('/user/forms', form, 'POST')

    def delete_form(self, formID):
        return self.fetch_url('/form/' + formID, method='DELETE')

    def edit_form(self, formID, body):
        return self.fetch_url('/form/' + formID + '/properties', body, 'PUT')
`;

  it("sends each method's own verb: the arm its literal selects, the verb urllib's Request takes from data and get_method", async () => {
    const model = await readSnippetModel("python", { "client.py": client });
    expect(shapes(judgedRequests(model))).toEqual(["DELETE /v1/form/{formID}", "GET /v1/user", "POST /v1/user/forms", "PUT /v1/form/{formID}/properties"]);
    // The Request(...) constructor calls build an object; they are not unread transport calls.
    expect(model.unread).toEqual([]);
  });
});

describe("tuple unpacking and keyword spreads", () => {
  it("reads a URL a helper returns in a tuple, and a verb and URL handed over in a **dict", async () => {
    const facts = await readSnippet("python", {
      "client.py": `import requests

class Client:
    def __init__(self):
        self._session = requests.Session()

    def _prepare(self, path):
        return "https://api.example.test" + path, {"accept": "application/json"}

    def _send(self, verb, path):
        url, headers = self._prepare(path)
        request_params = {"method": verb, "url": url, "headers": headers}
        return self._session.request(**request_params)

    def list_items(self):
        return self._send("GET", "/items")

    def remove_item(self, item_id):
        return self._send("DELETE", f"/items/{item_id}")
`,
    });
    expect(shapes(facts)).toEqual(["DELETE /items/{item_id}", "GET /items"]);
  });
});

describe("a folder that is itself the Python package", () => {
  it("resolves `from mailish import request` and `import mailish` to the folder's own files", async () => {
    // adapt reads an installed package folder (mailish/ with __init__.py at its root): the modules import their
    // package by its own name, so request.Request and mailish.api_url are this folder's.
    const { model } = await readSdk(join(import.meta.dirname, "fixtures", "adapt-v2", "py-module", "mailish"), { languages: ["python"], legacy: "off" });
    expect(shapes(judgedRequests(model))).toEqual([
      "GET /automations/{automation_id}/runs",
      "GET /emails/{email_id}",
      "GET /inboxes/{inbox_id}/threads/{thread_id}/emails",
      "PATCH /emails/{id}",
      "POST /emails",
    ]);
  });
});

describe("base URLs joined to a relative path", () => {
  it("joins an absolute base and a path word with the slash the code relies on, and reads False as false", async () => {
    // together-python: "%s%s" % (self.api_base, options.url) with api_base "https://api.example.test/v1" and
    // url "models"; `options.url if absolute else ...` with absolute=False never takes the first branch.
    const facts = await readSnippet("python", {
      "client.py": `import requests

BASE_URL = "https://api.example.test/v1"

class Requestor:
    def _url(self, url, absolute=False):
        return url if absolute else "%s%s" % (BASE_URL, url)

    def send(self, verb, url):
        return requests.request(verb, self._url(url))

    def list_models(self):
        return self.send("GET", "models")

    def get_model(self, model_id):
        return self.send("GET", "models/" + model_id)
`,
    });
    expect(shapes(facts)).toEqual(["GET /v1/models", "GET /v1/models/{model_id}"]);
  });
});
