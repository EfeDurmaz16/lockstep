import { describe, expect, it } from "vitest";
import { BlockStream, codeOnly, splitBlocks, type Block } from "../src/read/dialects/blocks.js";
import type { LanguageId } from "../src/lang.js";

function fns(text: string, language: LanguageId): string[] {
  return splitBlocks(text, language)
    .filter((block) => block.kind === "function")
    .map((block) => `${block.owner ? `${block.owner}.` : ""}${block.name} ${block.startLine}-${block.endLine}`);
}

function kinds(text: string, language: LanguageId, kind: Block["kind"]): Block[] {
  return splitBlocks(text, language).filter((block) => block.kind === kind);
}

describe("splitBlocks: TypeScript and JavaScript", () => {
  it("closes a method at its own brace through nested blocks, object literals and a multi-line return type", () => {
    const text = [
      "export class Files extends APIResource {",
      "  list(query: { a?: string } = {}, options?: RequestOptions): Promise<",
      "    [Result<FileObject, | errors.A | errors.B>, APICall]",
      "  > {",
      "    if (query.a) {",
      "      return { ok: { nested: true } };",
      "    }",
      "    return this._client.get('/files', { query, ...options });",
      "  }",
      "  delete(fileID: string): void {",
      "    this._client.delete(`/files/${fileID}`);",
      "  }",
      "}",
    ].join("\n");
    expect(fns(text, "ts")).toEqual(["Files.list 2-9", "Files.delete 10-12"]);
    expect(kinds(text, "ts", "class").map((block) => `${block.name} ${block.startLine}-${block.endLine}`)).toEqual(["Files 1-13"]);
  });

  it("ignores braces inside strings, template strings, regular expressions and comments", () => {
    const text = [
      "function a() {",
      "  const s = '}}}';",
      '  const d = "{";',
      "  const t = `x/${id}/{y}/${ { a: 1 }.a }`;",
      "  const r = /\\{([^}]+)\\}/g;",
      "  // a comment with }",
      "  /* a block comment with {",
      "     and } */",
      "  return s;",
      "}",
      "function b() {",
      "  return 1;",
      "}",
    ].join("\n");
    expect(fns(text, "ts")).toEqual(["a 1-10", "b 11-13"]);
  });

  it("reads arrow functions, a function assigned to a member, and decorators above a method", () => {
    const text = [
      "export const getApiKeys = <ThrowOnError extends boolean = false>(options?: Options) => {",
      "  return (options?.client ?? client).get({ url: '/api/v1/api_keys' });",
      "};",
      "routes.filesListFolder = function (arg, options) {",
      "  return this.request('files/list_folder', arg);",
      "};",
      "class Controller {",
      "  @Get('/x')",
      "  @Header('a', 'b')",
      "  find(id: string) {",
      "    return id;",
      "  }",
      "}",
      "const short = (x: number) => x + 1;",
      "const notAFunction = (a + b) * c;",
    ].join("\n");
    expect(fns(text, "ts")).toEqual(["getApiKeys 1-3", "routes.filesListFolder 4-6", "Controller.find 8-12", "short 14-14"]);
  });

  it("reads an arrow function that is an object literal property, and not a property that is a call or a value", () => {
    const text = [
      "export const TokensApiAxiosParamCreator = function (configuration?: Configuration) {",
      "    return {",
      "        deleteToken: async (id: string, options: RawAxiosRequestConfig = {}): Promise<RequestArgs> => {",
      "            const localVarRequestOptions = { method: 'DELETE', ...options };",
      "            return { url: '/x', options: localVarRequestOptions };",
      "        },",
      "        timeout: (options.timeout ?? 60) * 1000,",
      "        retries: 2,",
      "    }",
      "};",
    ].join("\n");
    expect(fns(text, "ts")).toEqual(["TokensApiAxiosParamCreator 1-10", "deleteToken 3-6"]);
  });

  it("does not take an overload signature, a call or a control statement for a method", () => {
    const text = [
      "class C {",
      "  create(body: A): Promise<B>;",
      "  create(body: A | B): Promise<B> {",
      "    if (body) {",
      "      foo(body);",
      "    }",
      "    for (const x of xs) {",
      "    }",
      "    return bar(body);",
      "  }",
      "}",
    ].join("\n");
    expect(fns(text, "ts")).toEqual(["C.create 3-10"]);
  });

  it("splits top-level statements around functions", () => {
    const text = ["import { a } from './a';", "export const routes = {", "  a: 1,", "};", "function f() {", "  return 1;", "}", "const x = 2;"].join("\n");
    expect(kinds(text, "ts", "statement").map((block) => `${block.name} ${block.startLine}-${block.endLine}`)).toEqual([" 1-1", "routes 2-4", "x 8-8"]);
  });
});

describe("splitBlocks: Go", () => {
  it("reads methods with receivers, interface{} in signatures and raw strings holding braces", () => {
    const text = [
      "type FileService struct {",
      "\tOptions []option.RequestOption",
      "}",
      "func (r *FileService) Get(ctx context.Context, opts map[string]interface{}) (res *File, err error) {",
      "\tpath := requestconfig.FormatPath(\"files/%s\", id)",
      "\traw := `{ \"a\": \"}\" }`",
      "\tif err != nil {",
      "\t\treturn nil, err",
      "\t}",
      "\treturn",
      "}",
      "func New() map[string]interface{} {",
      "\treturn nil",
      "}",
    ].join("\n");
    expect(fns(text, "go")).toEqual(["FileService.Get 4-11", "New 12-14"]);
    expect(kinds(text, "go", "class").map((block) => block.name)).toEqual(["FileService"]);
  });
});

describe("splitBlocks: Java, C# and PHP", () => {
  it("reads Java methods with annotations and generics, and skips an anonymous class", () => {
    const text = [
      "public class RawCallsClient {",
      "    @Override",
      "    public <T> ApiResponse<List<T>> list(final ApiCallback<T> cb) throws ApiException {",
      "        client.newCall(req).enqueue(new Callback() {",
      "            public void onResponse(Call call) {",
      "                String s = \"}\";",
      "            }",
      "        });",
      "        return null;",
      "    }",
      "}",
    ].join("\n");
    expect(fns(text, "java")).toEqual(["RawCallsClient.list 2-10", "RawCallsClient.onResponse 5-7"]);
  });

  it("reads C# methods next to verbatim strings and attributes", () => {
    const text = [
      "public class Client {",
      "    [Obsolete]",
      "    public async Task<Response> GetAsync(string id, CancellationToken ct = default) {",
      "        var s = @\"a \"\"}\"\" b\";",
      "        return await SendAsync($\"/x/{id}\");",
      "    }",
      "}",
    ].join("\n");
    expect(fns(text, "csharp")).toEqual(["Client.GetAsync 2-6"]);
  });

  it("reads PHP functions and skips a heredoc and a # comment holding braces", () => {
    const text = [
      "<?php",
      "class Accounts",
      "{",
      "    #[Pure]",
      "    public function get(string $id): ?array",
      "    {",
      "        $body = <<<EOT",
      "        { not code }",
      "        EOT;",
      "        # comment }",
      "        return ['path' => \"/accounts/{$id}\"];",
      "    }",
      "}",
    ].join("\n");
    expect(fns(text, "php")).toEqual(["Accounts.get 4-12"]);
  });
});

describe("splitBlocks: Python", () => {
  it("reads defs and classes by indentation, with decorators, multi-line signatures and docstrings", () => {
    const text = [
      "class Files(SyncAPIResource):",
      "    @cached_property",
      "    def with_raw_response(self) -> FilesWithRawResponse:",
      "        return FilesWithRawResponse(self)",
      "",
      "    def retrieve(",
      "        self,",
      "        file_id: str,",
      "    ) -> FileObject:",
      '        """',
      "Retrieve a file.",
      '        """',
      "        return self._get(",
      '            f"/files/{file_id}",',
      "        )",
      "",
      "def build_request(**kwargs):",
      '    _url = "/v2/x"',
      "    return HttpRequest(method=\"GET\", url=_url)",
      "x = bb.Route(",
      '    "list_folder",',
      "    1,",
      ")",
    ].join("\n");
    expect(fns(text, "python")).toEqual(["Files.with_raw_response 2-4", "Files.retrieve 6-15", "build_request 17-19"]);
    expect(kinds(text, "python", "statement").map((block) => `${block.name} ${block.startLine}-${block.endLine}`)).toEqual(["x 20-23"]);
  });
});

describe("splitBlocks: Ruby", () => {
  it("closes def, class and module at the matching end, through blocks, modifiers and heredocs", () => {
    const text = [
      "module Lob",
      "  class LettersApi",
      "    def cancel(ltr_id, opts = {})",
      "      return nil if ltr_id.nil?",
      "      [1, 2].each do |x|",
      "        puts x",
      "      end",
      "      sql = <<~SQL",
      "        end end end",
      "      SQL",
      "      local_var_path = '/letters/{ltr_id}'.sub('{' + 'ltr_id' + '}', ltr_id.to_s)",
      "      if opts[:a]",
      "        x = case opts[:b] when 1 then 2 end",
      "      end",
      "      @api_client.call_api(:DELETE, local_var_path)",
      "    end",
      "    def setter=(value); end",
      "  end",
      "end",
    ].join("\n");
    expect(fns(text, "ruby")).toEqual(["Lob::LettersApi.cancel 3-16", "Lob::LettersApi.setter= 17-17"]);
    expect(kinds(text, "ruby", "class").map((block) => `${block.name} ${block.startLine}-${block.endLine}`)).toEqual(["Lob 1-19", "LettersApi 2-18"]);
  });
});

describe("codeOnly and BlockStream", () => {
  it("blanks strings and comments and keeps every offset", () => {
    const text = 'a = "x{y}" // }\nb = 1';
    const code = codeOnly(text, "ts");
    expect(code.length).toBe(text.length);
    expect(code).toBe(`a = ${" ".repeat(6)} ${" ".repeat(4)}\nb = 1`);
  });

  for (const [language, make] of [
    ["go", (i: number) => [`func (s *Svc) Op${i}(ctx context.Context) error {`, `\tpath := "x/${i}"`, "\tif true {", "\t\treturn nil", "\t}", "\treturn nil", "}"]],
    ["python", (i: number) => [`    def op_${i}(self, *, a: str = "{") -> None:`, `        _url = "/x/${i}"`, "        return None", ""]],
    ["java", (i: number) => [`    public Call op${i}Call(String id) throws ApiException {`, `        String localVarPath = "/x/${i}";`, "        return null;", "    }"]],
  ] as const) {
    it(`a streamed ${language} file gives the same function blocks as the whole file`, () => {
      const body: string[] = [];
      for (let i = 0; i < 3000; i += 1) body.push(...make(i));
      const lines = language === "python" ? ["class Svc:", ...body] : language === "java" ? ["public class Svc {", ...body, "}"] : body;
      const whole = splitBlocks(lines.join("\n"), language).filter((block) => block.kind === "function");
      const streamed: Block[] = [];
      let chunks = 0;
      const stream = new BlockStream(language, (blocks) => {
        chunks += 1;
        streamed.push(...blocks.filter((block) => block.kind === "function"));
      });
      for (const line of lines) stream.push(line);
      stream.end();
      expect(chunks).toBeGreaterThan(1);
      expect(streamed.map((block) => `${block.owner}.${block.name}@${block.startLine}-${block.endLine}`)).toEqual(whole.map((block) => `${block.owner}.${block.name}@${block.startLine}-${block.endLine}`));
      expect(streamed).toHaveLength(3000);
    });
  }
});

describe("header search on blanked comments", () => {
  // A blanked doc comment is a line of spaces. The TypeScript and Java header patterns each had two blank runs
  // next to each other, so every such line backtracked in the square of its length: a generated SDK of long
  // indented doc comments (segmentio public-api-sdk-typescript) spent 300 ms in one regular expression.
  it.each(["ts", "java"] as const)("splits a %s file of long blank comment lines in linear time", (language) => {
    const comment = `/**\n${Array.from({ length: 400 }, () => `${" ".repeat(2000)}* x`).join("\n")}\n */\n`;
    const method = language === "ts" ? "  get(id: string) {\n    return this.client.get(`/a/${id}`);\n  }\n" : "  public Item get(String id) {\n    return client.get(\"/a/\" + id);\n  }\n";
    const text = `class Api {\n${comment}${method}}\n`;
    const started = performance.now();
    const blocks = splitBlocks(text, language);
    expect(performance.now() - started).toBeLessThan(400);
    expect(blocks.some((block) => block.name === "get")).toBe(true);
  });
});
