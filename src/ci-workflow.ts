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
      # Install the Lockstep CLI, then run the sampled temporary-surface checks.
      - run: lockstep inspect
      - run: lockstep generate
      - run: lockstep check
`;
}
