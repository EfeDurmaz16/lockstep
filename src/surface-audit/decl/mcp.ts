// How MCP servers declare their tools (design PR 9 section 4.7). Data only; decl/match.ts reads it.
import type { DeclRule } from "./types.js";

const TS = ["ts", "js"] as const;

export const MCP_RULES: readonly DeclRule[] = [
  // @modelcontextprotocol/sdk: server.tool(name, description?, paramsSchema?, annotations?, handler). The optional
  // parts are told apart by their value, so the rule is marked overloaded.
  { id: "mcp-ts-sdk-tool", kind: "tool", languages: [...TS], call: "^tool$", overloaded: true, name: { arg: 0 }, handler: { arg: -1 } },
  // @modelcontextprotocol/sdk: server.registerTool(name, { title, description, inputSchema, annotations }, handler).
  {
    id: "mcp-ts-sdk-register",
    kind: "tool",
    languages: [...TS],
    call: "^registerTool$",
    name: { arg: 0 },
    description: { arg: 1, key: "description" },
    inputs: { arg: 1, key: "inputSchema" },
    hints: { arg: 1, key: "annotations" },
    handler: { arg: 2 },
  },
  // punkpeye/fastmcp: server.addTool({ name, description, parameters, annotations, execute }).
  {
    id: "fastmcp-ts-addtool",
    kind: "tool",
    languages: [...TS],
    call: "^addTool$",
    name: { arg: 0, key: "name" },
    description: { arg: 0, key: "description" },
    inputs: { arg: 0, key: "parameters" },
    hints: { arg: 0, key: "annotations" },
    handler: { arg: 0, key: "execute" },
  },
  // FastMCP in the MCP Python SDK and jlowin/fastmcp: @mcp.tool(), @mcp.tool(name=..., description=..., annotations=...),
  // and the bare @mcp.tool. The decorated function is the handler; its parameters are the inputs.
  {
    id: "mcp-python-decorator",
    kind: "tool",
    languages: ["python"],
    annotation: "^(?:[A-Za-z_]\\w*\\.)+tool$",
    name: { key: "name", fn: true },
    description: { key: "description" },
    hints: { key: "annotations" },
    handler: { fn: true },
    inputs: { fn: true },
  },
  // mark3labs/mcp-go: mcp.NewTool("name", mcp.WithDescription("..."), mcp.WithString("id", mcp.Required()), ...), bound
  // to its handler by s.AddTool(tool, handler).
  {
    id: "mcp-go-newtool",
    kind: "tool",
    languages: ["go"],
    call: "^NewTool$",
    name: { arg: 0 },
    description: { option: "^WithDescription$" },
    inputOptions: { call: "^With(String|Number|Boolean|Array|Object|Integer)$", required: "^Required$" },
    hintOption: "^With(ReadOnly|Destructive|Idempotent|OpenWorld)HintAnnotation$",
    register: { call: "^AddTool$", decl: 0, handler: 1 },
  },
  // Stainless generated MCP servers: one tool per file, `export const tool: Tool = { name, description, inputSchema,
  // annotations }` beside `export const handler = async (client, args) => ...`.
  {
    id: "stainless-tool-file",
    kind: "tool",
    languages: [...TS],
    literal: { requireKeys: ["name", "inputSchema"] },
    name: { key: "name" },
    description: { key: "description" },
    inputs: { key: "inputSchema" },
    hints: { key: "annotations" },
    handler: { export: "handler" },
  },
  // Speakeasy generated MCP servers: `export const tool$x: ToolDefinition = { name, description, annotations, args,
  // tool: async (client, args, ctx) => ... }`.
  {
    id: "speakeasy-tool-file",
    kind: "tool",
    languages: [...TS],
    literal: { requireKeys: ["name", "tool"] },
    name: { key: "name" },
    description: { key: "description" },
    inputs: { key: "args" },
    hints: { key: "annotations" },
    handler: { key: "tool" },
  },
  // An in-house tool descriptor registered by a loop: netlify-mcp writes { domain, operation, description, inputSchema,
  // toolAnnotations, cb } per tool and registers it as netlify-<domain>-<operation> (verbose mode) or behind one tool
  // per domain with an operation selector. The operation is the name the tool's users and the labels use.
  {
    id: "domain-tool-descriptor",
    kind: "tool",
    languages: [...TS],
    literal: { requireKeys: ["operation", "inputSchema", "cb"] },
    name: { key: "operation" },
    description: { key: "description" },
    inputs: { key: "inputSchema" },
    hints: { key: "toolAnnotations" },
    handler: { key: "cb" },
  },
];
