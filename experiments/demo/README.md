# Harbor demo

Reference environment. Not a customer.

```bash
pnpm build
pnpm lockstep audit --demo --out experiments/demo
```

That command rewrites `harbor-before/`, `harbor-after/`, `harbor-demo.html`, and `harbor-before-after.md`. The HTML numbers are that run's finding counts. Do not commit the before/after folders.
