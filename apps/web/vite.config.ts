import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: ".",
  resolve: {
    alias: {
      "@engine": resolve(__dirname, "../../src"),
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        misses: resolve(__dirname, "misses.html"),
      },
    },
  },
});
