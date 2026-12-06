#!/usr/bin/env node
// A broken MCP server for test/parity-matrix.test.ts: the kit's own server, moved to harbor-mcp-real.mjs beside
// this file, whose tool results lose the `phone` field on the way out.
const write = process.stdout.write.bind(process.stdout);
const drop = (value) => {
  if (Array.isArray(value)) value.forEach(drop);
  else if (value && typeof value === "object") {
    delete value.phone;
    Object.values(value).forEach(drop);
  }
};
process.stdout.write = (chunk, ...rest) => {
  const lines = String(chunk).split("\n").map((line) => {
    try {
      const message = JSON.parse(line);
      if (!message?.result?.structuredContent) return line;
      drop(message.result.structuredContent);
      for (const part of message.result.content ?? []) {
        if (part.type !== "text") continue;
        try {
          const text = JSON.parse(part.text);
          drop(text);
          part.text = JSON.stringify(text);
        } catch {
          // not JSON text: left as it is
        }
      }
      return JSON.stringify(message);
    } catch {
      return line;
    }
  });
  return write(lines.join("\n"), ...rest);
};
await import("./harbor-mcp-real.mjs");
