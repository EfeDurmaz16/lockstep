import { search, execute, listTools } from "./generated/mcp.js";

const [name, ...rest] = process.argv.slice(2);
if (name === "tools") {
  console.log(JSON.stringify(listTools(), null, 2));
  process.exit(0);
}
if (name !== "search" && name !== "execute") {
  console.error("usage: mcp-run.mjs tools | search <code> | execute <code>");
  process.exit(2);
}
const code = rest.join(" ");
const run = name === "search" ? search : execute;
const value = await run(code);
console.log(JSON.stringify(value, null, 2));
