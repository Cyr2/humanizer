import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      include: ["src/**"],
      // The entry point only wires the real SDK and the port together.
      exclude: ["src/index.ts"],
      thresholds: { lines: 80, branches: 75 },
    },
  },
});
