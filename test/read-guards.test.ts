// A transport that branches on the verb its caller passes (`if method == "GET" { ... } else if method ==
// "POST" { ... }`) sends only the branch the caller's literal selects. Before guards were read, every public
// method got every verb of the transport as a fact (jotform-api-go GetUser read as GET, POST, PUT and DELETE
// /v1/user; mailchimp-marketing-python 270 method and path pairs with three or more verbs), and the fleet
// reported the phantom verbs as findings. Each snippet is written for the test in the shape of those SDKs.
import { describe, expect, it } from "vitest";
import { readSnippet } from "./helpers/read.js";
import type { RequestFact } from "../src/read/model.js";

const shapes = (facts: readonly RequestFact[]): string[] => [...new Set(facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`))].sort();

describe("calls under a comparison with the caller's verb", () => {
  it("Go: an else-if chain and a switch on the verb send only the selected branch", async () => {
    const facts = await readSnippet("go", {
      "go.mod": "module example.test/acme\n",
      "client.go": [
        "package acme",
        "",
        'import "net/http"',
        "",
        "type Client struct{ base string }",
        "",
        "func (c Client) execute(path string, method string) (*http.Response, error) {",
        "\tvar req *http.Request",
        '\tif method == "GET" {',
        '\t\treq, _ = http.NewRequest("GET", c.base+"/v1/"+path, nil)',
        '\t} else if method == "POST" {',
        '\t\treq, _ = http.NewRequest("POST", c.base+"/v1/"+path, nil)',
        "\t} else {",
        '\t\treq, _ = http.NewRequest("DELETE", c.base+"/v1/"+path, nil)',
        "\t}",
        "\treturn http.DefaultClient.Do(req)",
        "}",
        "",
        "func (c Client) send(path string, method string) (*http.Response, error) {",
        "\tswitch method {",
        '\tcase "PUT", "PATCH":',
        '\t\treq, _ := http.NewRequest(method, c.base+"/v2/"+path, nil)',
        "\t\treturn http.DefaultClient.Do(req)",
        "\tdefault:",
        '\t\treq, _ := http.NewRequest("GET", c.base+"/v2/"+path, nil)',
        "\t\treturn http.DefaultClient.Do(req)",
        "\t}",
        "}",
        "",
        'func (c Client) GetUser() (*http.Response, error) { return c.execute("user", "GET") }',
        'func (c Client) CreateForm() (*http.Response, error) { return c.execute("forms", "POST") }',
        'func (c Client) DeleteForm() (*http.Response, error) { return c.execute("form", "DELETE") }',
        'func (c Client) PutLabel() (*http.Response, error) { return c.send("labels", "PUT") }',
        'func (c Client) ListLabels() (*http.Response, error) { return c.send("labels", "LIST") }',
        "",
      ].join("\n"),
    });
    expect(shapes(facts)).toEqual(["DELETE /v1/form", "GET /v1/user", "GET /v2/labels", "POST /v1/forms", "PUT /v2/labels"]);
  });

  it("Python: an elif chain two calls down settles on the literal of the public method", async () => {
    const facts = await readSnippet("python", {
      "acme/__init__.py": "from .client import Client\n",
      "acme/client.py": [
        "import requests",
        "",
        "class Client:",
        "    def __init__(self, base='https://api.acme.test'):",
        "        self.base = base",
        "",
        "    def request(self, method, url, body=None):",
        '        if method == "GET":',
        "            return requests.get(url)",
        '        elif method in ("HEAD", "OPTIONS"):',
        "            return requests.head(url)",
        '        elif method == "POST":',
        "            return requests.post(url, json=body)",
        '        elif method != "DELETE":',
        "            return requests.put(url, json=body)",
        "        else:",
        "            return requests.delete(url)",
        "",
        "    def call_api(self, path, method, body=None):",
        "        return self.request(method, self.base + path, body)",
        "",
        "    def get_list(self, list_id):",
        "        return self.call_api('/lists/' + list_id, 'GET')",
        "",
        "    def create_list(self, body):",
        "        return self.call_api('/lists', 'POST', body)",
        "",
        "    def delete_list(self, list_id):",
        "        return self.call_api('/lists/' + list_id, 'DELETE')",
        "",
        "    def replace_list(self, list_id, body):",
        "        return self.call_api('/lists/' + list_id, 'PATCH', body)",
        "",
      ].join("\n"),
    });
    expect(shapes(facts)).toEqual(["DELETE /lists/{list_id}", "GET /lists/{list_id}", "POST /lists", "PUT /lists/{list_id}"]);
  });

  it("TypeScript: an if chain and a switch on the verb send only the selected branch; a verb the reader cannot see keeps every branch", async () => {
    const facts = await readSnippet(["ts"], {
      "package.json": JSON.stringify({ name: "acme", main: "index.ts" }),
      "index.ts": [
        'import axios from "axios";',
        "",
        "export class Acme {",
        "  private send(method: string, path: string) {",
        '    if (method === "GET") return axios.get(`https://api.acme.test${path}`);',
        '    else if (method === "POST") return axios.post(`https://api.acme.test${path}`);',
        "    else return axios.delete(`https://api.acme.test${path}`);",
        "  }",
        "  private write(method: string, path: string) {",
        "    switch (method) {",
        '      case "PUT":',
        '      case "PATCH":',
        "        return axios.put(`https://api.acme.test${path}`);",
        '      case "HEAD":',
        "        return axios.head(`https://api.acme.test${path}`);",
        "      default:",
        "        return axios.patch(`https://api.acme.test${path}`);",
        "    }",
        "  }",
        '  getUser() { return this.send("GET", "/user"); }',
        '  createForm() { return this.send("POST", "/forms"); }',
        '  dropForm() { return this.send("DELETE", "/forms"); }',
        '  putLabel() { return this.write("PATCH", "/labels"); }',
        '  probe() { return this.write("HEAD", "/labels"); }',
        '  anything(verb: string) { return this.send(verb, "/any"); }',
        "}",
        "",
      ].join("\n"),
    });
    // The switch's default arm is never ruled out by a guard (PATCH /labels stays an alternative of both
    // write callers). `anything` passes a verb the reader cannot see, so each branch of send stays.
    expect(shapes(facts)).toEqual(["DELETE /any", "DELETE /forms", "GET /any", "GET /user", "HEAD /labels", "PATCH /labels", "POST /any", "POST /forms", "PUT /labels"]);
  });
});
