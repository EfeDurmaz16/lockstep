// The child process generateTempKit starts for a large spec: opens the spec with the options the
// run opened it with and writes its kit into the folder named in the request file. It holds no
// credential and reads nothing but the request and the spec.
import { readFileSync } from "node:fs";
import { openApi } from "../graph/lower.js";
import { writeTempKit } from "./kit.js";

interface KitRequest {
  spec: string;
  load: Record<string, unknown>;
  cwd: string;
  kitDir: string;
}

const file = process.argv[2];
if (!file) {
  process.stderr.write("kit-child: no request file\n");
  process.exit(2);
}
const request = JSON.parse(readFileSync(file, "utf8")) as KitRequest;
// The graph and the document are all the generator reads: the contract around them (validators,
// operations) is not built here, so its memory is not spent twice.
writeTempKit(openApi(request.spec, request.load), request.cwd, request.kitDir);
