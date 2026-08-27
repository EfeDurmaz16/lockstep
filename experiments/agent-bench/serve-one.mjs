import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
const L = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const { parseOpenApi } = await import(`${L}/dist/src/parse.js`);
const { startReferenceServer } = await import(`${L}/dist/src/serve.js`);
const ir = parseOpenApi(process.argv[2], readFileSync(process.argv[2], "utf8"));
const server = await startReferenceServer(ir, 0);
console.log(JSON.stringify({ url: server.url, token: server.token }));
