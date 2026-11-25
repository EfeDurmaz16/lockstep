import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { listSourceFiles } from "../src/read/files.js";

const roots: string[] = [];
function tree(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-read-files-"));
  roots.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("listSourceFiles", () => {
  it("keeps the extractors' skip rules: tests, examples, vendored JSON libraries, sample apps, declarations", () => {
    const root = tree({
      "src/client.ts": "export const a = 1;\n",
      "src/client.test.ts": "x",
      "test/helper.ts": "x",
      "examples/demo.ts": "x",
      "sample_app/app.rb": "x",
      "src/types.d.ts": "x",
      "src/org/json/JSONObject.java": "x",
      "lib/conftest.py": "x",
      "go/client_test.go": "x",
      "go/client.go": "package x\n",
      ".hidden/x.ts": "x",
    });
    const listed = listSourceFiles(root);
    expect(listed.files.map((file) => `${file.rel} ${file.language}`)).toEqual(["go/client.go go", "src/client.ts ts"]);
    expect(listed.skipped).toEqual([]);
    expect(listed.artifacts.declarations).toBe(1);
  });

  it("skips IntelliJ's out/production compile output, which copies every class (shippo-php-sdk)", () => {
    const root = tree({ "src/Shippo.php": "<?php\n", "out/production/shippo-php-sdk/src/Shippo.php": "<?php\n", "src/out/production/Keep.php": "<?php\n" });
    expect(listSourceFiles(root).files.map((file) => file.rel).sort()).toEqual(["src/Shippo.php", "src/out/production/Keep.php"].sort());
  });

  it("skips .NET test, sample and benchmark projects, bin and obj output, and *Tests.cs files", () => {
    // contentful.net read 371 dynamic-path sites from Contentful.Core.Tests before this rule.
    const root = tree({
      "Contentful.Core/Contentful.Core.csproj": "<Project />\n",
      "Contentful.Core/ContentfulClient.cs": "class A {}\n",
      "Contentful.Core/Requests.cs": "class R {}\n",
      "Contentful.Core.Tests/ClientTests.cs": "x",
      "Xero.NetStandard.OAuth2.Test/Api.cs": "x",
      "EasyPost.Benchmarks/Bench.cs": "x",
      "Contentful.Core/bin/Debug/Gen.cs": "x",
      "Contentful.Core/obj/Gen.cs": "x",
      "Contentful.Core/ContentfulClientTests.cs": "x",
    });
    expect(listSourceFiles(root).files.map((file) => file.rel)).toEqual(["Contentful.Core/ContentfulClient.cs", "Contentful.Core/Requests.cs"]);
  });

  it("keeps bin/ and obj/ that are not .NET build output (a Node CLI's bin entry, Ruby and Python scripts)", () => {
    // OLD (566229cc): bin and obj were skipped for every language, so a Node CLI whose package.json "bin"
    // is bin/widgets.js read no file and abstained no-source-in-repo.
    const root = tree({
      "package.json": '{"name":"widgets","bin":{"widgets":"bin/widgets.js"}}\n',
      "bin/widgets.js": "fetch('https://api.example.com/widgets');\n",
      "ruby/bin/console.rb": "puts 1\n",
      "obj/model.py": "x = 1\n",
      "Net/Net.csproj": "<Project />\n",
      "Net/Client.cs": "class C {}\n",
      "Net/bin/Debug/Gen.cs": "x",
      "Net/obj/Gen.cs": "x",
    });
    expect(listSourceFiles(root).files.map((file) => file.rel).sort()).toEqual(["Net/Client.cs", "bin/widgets.js", "obj/model.py", "ruby/bin/console.rb"]);
  });

  it("reads a skipped folder after all when the package's own code imports a module inside it", () => {
    // Synthetic shapes of generated clients whose API has a resource named "tests" or "samples". OLD: both
    // folders were skipped by name, so their requests were never read and their operations looked absent.
    const root = tree({
      "src/acme/__init__.py": "from .client import Acme\n",
      "src/acme/client.py": "from .voices.client import VoicesClient\nfrom .agents import (\n    tests,\n)\n",
      "src/acme/agents/__init__.py": "",
      "src/acme/agents/tests/__init__.py": "",
      "src/acme/agents/tests/client.py": "class TestsClient:\n    pass\n",
      "src/acme/voices/client.py": "from acme.voices.samples.client import SamplesClient\n",
      "src/acme/voices/samples/client.py": "class SamplesClient:\n    pass\n",
      "src/acme/voices/samples/examples/run.py": "print(1)\n",
      "tests/test_client.py": "from acme.client import Acme\n",
      "tests/conformance/run.py": "x = 1\n",
      "ts/src/index.ts": 'export * as tests from "./resources/tests";\n',
      "ts/src/resources/tests/index.ts": 'export { TestsClient } from "./client/Client";\n',
      "ts/src/resources/tests/client/Client.ts": "export class TestsClient {}\n",
      "ts/test/unit.ts": 'import "../src/index";\n',
      "go.mod": "module example.test/acme\n\ngo 1.22\n",
      "goclient/client.go": 'package goclient\n\nimport "example.test/acme/goclient/samples"\n\nvar _ = samples.X\n',
      "goclient/samples/samples.go": "package samples\n\nvar X = 1\n",
      "goclient/examples/main.go": 'package main\n\nimport "github.com/other/lib/examples"\n',
    });
    expect(listSourceFiles(root).files.map((file) => file.rel)).toEqual([
      "goclient/client.go",
      "goclient/samples/samples.go",
      "src/acme/__init__.py",
      "src/acme/agents/__init__.py",
      "src/acme/agents/tests/__init__.py",
      "src/acme/agents/tests/client.py",
      "src/acme/client.py",
      "src/acme/voices/client.py",
      "src/acme/voices/samples/client.py",
      "ts/src/index.ts",
      "ts/src/resources/tests/client/Client.ts",
      "ts/src/resources/tests/index.ts",
    ]);
  });

  it("lists a file over the size limit, a binary file and nothing else in skipped", () => {
    const root = tree({ "big.py": "x = 1\n".repeat(200), "blob.go": Buffer.from([0x70, 0x00, 0x01]), "ok.rb": "x = 1\n" });
    const listed = listSourceFiles(root, { maxFileBytes: 1000 });
    expect(listed.files.map((file) => file.rel)).toEqual(["ok.rb"]);
    expect(listed.skipped).toEqual([
      { file: "big.py", bytes: 1200, reason: "too-large" },
      { file: "blob.go", bytes: 3, reason: "binary" },
    ]);
  });

  it("reads files the old 8 MiB rule dropped in silence, up to 64 MiB by default", () => {
    const root = tree({ "huge.py": `x = "${"a".repeat(9 * 1024 * 1024)}"\n` });
    const listed = listSourceFiles(root);
    expect(listed.files.map((file) => file.rel)).toEqual(["huge.py"]);
    expect(listed.skipped).toEqual([]);
  });

  it("keeps one copy of a module shipped in several builds, and drops builds when source exists", () => {
    const root = tree({
      "src/index.ts": "export * from './a';\n".repeat(80),
      "dist/index.js": "x".repeat(2000),
      "dist/index.mjs": "x".repeat(2000),
      "dist/esm/index.js": "x".repeat(2000),
      "only-built/dist/thing.cjs": "x".repeat(2000),
      "only-built/dist/thing.mjs": "x".repeat(2000),
    });
    expect(listSourceFiles(root).files.map((file) => file.rel)).toEqual(["src/index.ts"]);
    const built = tree({ "dist/thing.cjs": "x".repeat(2000), "dist/thing.mjs": "x".repeat(2000), "index.js": "module.exports = require('./dist/thing.cjs');\n" });
    expect(listSourceFiles(built).files.map((file) => `${file.rel} ${file.built}`)).toEqual(["dist/thing.mjs true", "index.js false"]);
  });

  it("follows no symlink and walks deep trees without recursion", () => {
    const deep = Array.from({ length: 200 }, (_, index) => `d${index % 10}`).join("/");
    const root = tree({ [`${deep}/leaf.go`]: "package leaf\n", "real/a.py": "x = 1\n" });
    symlinkSync(join(root, "real"), join(root, "link"));
    const listed = listSourceFiles(root);
    expect(listed.files.map((file) => file.rel)).toEqual([`${deep}/leaf.go`, "real/a.py"]);
  });

  it("counts other source languages, compiled artifacts, a submodule file and a codegen build plugin", () => {
    const root = tree({
      "Sources/Client.swift": "x",
      "Sources/Model.swift": "x",
      "app/Api.kt": "x",
      "Lib/Client.cs": "class C {}\n",
      "libs/sdk.jar": Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      "dist/sdk.min.js": "x",
      ".gitmodules": "[submodule]\n",
      "build.gradle": "plugins {\n  id 'org.openapi.generator' version '7.0.0'\n}\n",
    });
    const listed = listSourceFiles(root);
    expect(listed.files.map((file) => `${file.rel} ${file.language}`)).toEqual(["Lib/Client.cs csharp"]);
    expect(listed.otherLanguages).toEqual({ Swift: 2, Kotlin: 1 });
    expect(listed.artifacts).toEqual({ compiled: 1, minified: 1, declarations: 0, gitmodules: true, codegenPlugin: { file: "build.gradle", line: 2 } });
  });

  it("marks generated headers and filters by language", () => {
    const root = tree({ "api.go": "// Code generated by ogen, DO NOT EDIT.\npackage api\n", "hand.go": "package api\n", "x.py": "x = 1\n" });
    const listed = listSourceFiles(root, { languages: ["go"] });
    expect(listed.files.map((file) => `${file.rel} ${file.generatedHeader}`)).toEqual(["api.go true", "hand.go false"]);
  });

  it("lists a single file root", () => {
    const root = tree({ "one.rb": "x = 1\n" });
    expect(listSourceFiles(join(root, "one.rb")).files.map((file) => file.rel)).toEqual(["one.rb"]);
  });
});
