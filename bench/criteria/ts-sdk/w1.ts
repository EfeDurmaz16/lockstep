// ts-sdk/W1: every call sends the request the spec describes (bench/criteria/wire-correctness.ts).
import { replaceInFile } from "../../core/mutation.js";
import { wireCorrectness } from "../wire-correctness.js";
import { ref } from "./refs.js";

export const w1 = wireCorrectness({
  area: "ts-sdk",
  owner: 6,
  targets: ["ts"],
  exemplarRefs: [
    ref.openai("src/client.ts", 2257, "buildRequest: the method, the query and a JSON body with content-type application/json, as the operation declares"),
    ref.stripe("src/RequestSender.ts", undefined, "the request carries the method, path and encoded params the API documents"),
  ],
  redFixtures: [
    {
      id: "json-as-text",
      describe: "JSON request bodies are sent as content-type text/plain",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/request.mjs", 'case "json":\n            return { body: JSON.stringify(body), contentType: spec.contentType, replayable: true };', 'case "json":\n            return { body: JSON.stringify(body), contentType: "text/plain", replayable: true };', "send JSON bodies as text/plain"));
      },
    },
  ],
});
