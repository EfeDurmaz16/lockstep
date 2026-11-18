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
        return fx.mutate(base, replaceInFiles(["src/**/_base_client.py"], "for key, value in query.items() if value is not None}", "for key, value in query.items() if value}", "drop falsy query values"));
      },
    },
    {
      id: "patch-as-put",
      describe: "every PATCH is sent as PUT",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFiles(["src/**/_base_client.py"], "self._http.build_request(current_method,", 'self._http.build_request("PUT" if current_method == "PATCH" else current_method,', "send PATCH as PUT"),
        );
      },
    },
  ],
});
