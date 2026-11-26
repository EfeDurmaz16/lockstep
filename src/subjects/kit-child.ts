// The child process generateTempKit starts for a large spec: opens the spec with the options the
// run opened it with and writes its kit into the folder named in the request file. It holds no
// credential and reads nothing but the request and the spec.
import { readFileSync } from "node:fs";
import { openContract } from "../contract/doc.js";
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
writeTempKit(openContract(request.spec, request.load), request.cwd, request.kitDir);
