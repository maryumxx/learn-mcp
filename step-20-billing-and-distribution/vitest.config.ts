import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc", environment: "local" },
    miniflare: {
      bindings: {
        BETTER_AUTH_URL: "http://127.0.0.1:8806",
        BETTER_AUTH_SECRET: "fixed-test-fixture-secret-for-vitest-only-2026",
        CONFIRMATION_SECRET: "fixed-confirmation-secret-for-vitest-only-2026",
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
      },
    },
  })],
});
