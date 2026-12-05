import assert from "node:assert/strict";
import { test } from "node:test";
import { ValidationError } from "../src/errors.ts";
import { encodeMultipart, fileFromStream, toFile } from "../src/multipart.ts";

const text = async (body: unknown): Promise<string> => new Response(body as BodyInit).text();

test("multipart: text fields, file parts with name and type, a replayable Blob when nothing streams", async () => {
  const encoded = encodeMultipart({ purpose: "a", file: new File(["hello"], "notes.txt", { type: "text/plain" }), meta: { k: "v" } }, ["file"], "B");
  assert.equal(encoded.contentType, "multipart/form-data; boundary=B");
  assert.equal(encoded.replayable, true);
  assert.equal(await text(encoded.body), [
    "--B", 'Content-Disposition: form-data; name="purpose"', "", "a",
    "--B", 'Content-Disposition: form-data; name="file"; filename="notes.txt"', "Content-Type: text/plain", "", "hello",
    "--B", 'Content-Disposition: form-data; name="meta[k]"', "", "v",
    "--B--", "",
  ].join("\r\n"));
});

test("multipart: a stream part is sent unbuffered in a one-shot body; a plain object where a file belongs is refused", async () => {
  let pulled = 0;
  const source = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; if (pulled > 3) controller.close(); else controller.enqueue(new Uint8Array([65])); } });
  const encoded = encodeMultipart({ file: fileFromStream(source, "big.bin") }, ["file"], "B");
  assert.equal(encoded.replayable, false);
  assert.equal(pulled, 0);
  assert.match(await text(encoded.body), /filename="big\.bin"\r\nContent-Type: application\/octet-stream\r\n\r\nAAA\r\n--B--/);
  assert.throws(() => encodeMultipart({ file: { name: "x", data: "y" } }, ["file"], "B"), ValidationError);
});

test("toFile reads bytes, buffers, responses and streams into a File", async () => {
  assert.equal(await (await toFile(new Uint8Array([104, 105]), "a.txt")).text(), "hi");
  assert.equal((await toFile(new Response("r"), "b", { type: "text/plain" })).type, "text/plain");
  const file = await toFile(fileFromStream(new Response("s").body!, "c.bin"));
  assert.equal(file.name, "c.bin");
  assert.equal(await file.text(), "s");
});
