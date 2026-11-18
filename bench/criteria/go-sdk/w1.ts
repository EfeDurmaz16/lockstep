// go-sdk/W1: every call sends the request the spec describes (bench/criteria/wire-correctness.ts).
import { replaceInFile } from "../../core/mutation.js";
import { wireCorrectness } from "../wire-correctness.js";
import { ref } from "./refs.js";

export const w1 = wireCorrectness({
  area: "go-sdk",
  owner: 6,
  targets: ["go"],
  exemplarRefs: [
    ref.openai("internal/requestconfig/requestconfig.go", 199, "NewRequestConfig: the method, the URL with its query, and a JSON body with Content-Type application/json"),
    ref.stripe("stripe.go", undefined, "the backend sends the documented method and encoded params"),
  ],
  redFixtures: [
    {
      id: "json-as-text",
      describe: "request bodies are sent with Content-Type text/plain",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("go/client.go", 'header.Set("Content-Type", contentType)', 'header.Set("Content-Type", "text/plain")', "send bodies as text/plain"));
      },
    },
  ],
});
