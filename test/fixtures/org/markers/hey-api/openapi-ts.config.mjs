import { defineConfig } from "@hey-api/openapi-ts";

export default defineConfig({ input: "./spec/acme.yaml", output: { path: "lib/api" } });
