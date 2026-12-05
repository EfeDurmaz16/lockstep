# Fakeco

A fake API for bench's own tests.

## Install

<!-- static: install -->
```sh
npm install
npm run build
node bin/fakeco-mcp.mjs
```

## Quickstart

<!-- example: widgets.get#minimal ts -->
```ts
const widget = await client.widgets.get("wid_123");
```

<!-- static: output widgets.get#minimal -->
```json
{ "id": "wid_123", "name": "Bolt" }
```

## Authentication

<!-- static: env -->
```sh
FAKECO_API_KEY=your-key
```

## AI agents

<!-- static: mcp-config -->
```json
{ "mcpServers": { "fakeco": { "command": "fakeco-mcp", "env": { "FAKECO_API_KEY": "your-key" } } } }
```

## CLI

<!-- example: widgets.list#minimal cli -->
```sh
fakeco widgets list --per-page 25
```
