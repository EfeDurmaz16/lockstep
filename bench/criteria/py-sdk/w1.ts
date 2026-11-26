// py-sdk/W1: every call sends the request the spec describes, sync and async (bench/criteria/wire-correctness.ts).
import { replaceInFiles } from "../../core/mutation.js";
import { wireCorrectness } from "../wire-correctness.js";
import { ref } from "./refs.js";

export const w1 = wireCorrectness({
  area: "py-sdk",
  owner: 6,
  targets: ["python", "python-async"],
  exemplarRefs: [
    ref.openai("src/openai/_base_client.py", 599, "_build_request: the method, params through the query stringifier, and json_data as the JSON body"),
    ref.httpx("httpx/_utils.py", 15, "primitive_value_to_str: False becomes false and 0 becomes 0 on the wire, never dropped"),
  ],
  redFixtures: [
    {
      id: "falsy-query-dropped",
      describe: "query values that are falsy (0, False, an empty string) are dropped instead of sent",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["src/**/_runtime/_request.py"], "    return [(name, stringify(value))]\n", "    return [(name, stringify(value))] if value else []\n", "drop falsy query values"));
      },
    },
    {
      id: "patch-as-put",
      describe: "every PATCH is sent as PUT",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFiles(["src/**/_runtime/_*/_client.py"], 'return Prepared(op["method"].upper(), url,', 'return Prepared("PUT" if op["method"].upper() == "PATCH" else op["method"].upper(), url,', "send PATCH as PUT"),
        );
      },
    },
  ],
});
