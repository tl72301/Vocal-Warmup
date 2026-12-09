import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Networked gate tests (call OpenAI). Run: NODE_USE_ENV_PROXY=1 npx vitest run --config vitest.gate.config.mts
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/stubs/server-only.ts", import.meta.url)),
    },
  },
  test: { include: ["tests/drills/**/*.gate.ts", "tests/plan/**/*.gate.ts", "tests/proof/**/*.gate.ts"], environment: "node", testTimeout: 900_000, hookTimeout: 900_000 },
});
