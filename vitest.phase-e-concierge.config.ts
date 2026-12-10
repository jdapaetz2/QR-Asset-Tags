import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Engineering Phase E5B — the concierge rehearsal (`npm run test:phase-e-concierge`): the three-day service end to end
 * on the repo's LOCAL Supabase stack with SYNTHETIC packages only, through the real commands (tests/phase-e-concierge).
 * Separate from `npm test` (it needs Docker) and from test:phase-e-local (it takes 30 to 45 minutes). One ordered file,
 * one worker: every step builds on the state the previous step left. It reuses the local suite's global setup (the
 * loopback checks and the hosted-parity grants). No environment file is loaded (envDir points at the test folder, which
 * has none), so nothing can reach a hosted project or send email.
 */
export default defineConfig({
  envDir: fileURLToPath(new URL("./tests/phase-e-concierge", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/setup/server-only-stub.ts", import.meta.url)),
      "client-only": fileURLToPath(new URL("./tests/setup/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/phase-e-concierge/**/*.local.test.ts"],
    globalSetup: ["tests/phase-e-local/global-setup.ts"],
    pool: "forks",
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 1_500_000,
    hookTimeout: 600_000,
  },
});
