export function renderCi(): string {
  return `name: lockstep
on:
  push:
  pull_request:
jobs:
  api:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - run: corepack enable
      - run: pnpm install --frozen-lockfile
      - run: pnpm build
      - run: pnpm lockstep inspect
      - run: pnpm lockstep generate
      # Four claims: SDK=HTTP, CLI=SDK, MCP execute=SDK, docs run.
      - run: pnpm lockstep check
      - run: pnpm lockstep diff --observe
      - run: pnpm lockstep audit --out lockstep-audit
        env:
          LOCKSTEP_TOKEN: \${{ secrets.LOCKSTEP_TOKEN }}
`;
}
