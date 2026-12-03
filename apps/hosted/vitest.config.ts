import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

import { sharedTest } from "../../vitest.shared.ts";
import { viewerAssets } from "./src/viewer-assets.ts";

// The tests run inside workerd, with local D1 and R2 bindings and settings named as `alchemy.run.ts`
// names them. The viewer's files are a small fixture directory, served by the same rules as the deploy.
// The D1 migrations are read here, in Node, and applied by the tests through `applyD1Migrations`.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      main: "./test/restore-worker.ts",
      miniflare: {
        compatibilityDate: "2026-11-20",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: ["DB", "DRILL_SOURCE", "DRILL_TARGET"],
        r2Buckets: ["BLOBS", "DRILL_BLOBS"],
        durableObjects: {
          DRILL_ROOMS: { className: "DrillRoom", useSQLite: true },
          ROOMS: { className: "PrdRoom", useSQLite: true },
        },
        assets: {
          directory: "./test/viewer",
          binding: "ASSETS",
          run_worker_first: viewerAssets.runWorkerFirst,
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: viewerAssets.notFoundHandling },
        },
        bindings: {
          MIGRATIONS: await readD1Migrations("./src/d1/migrations"),
          PRDDD_STAGE: "test",
          PRDDD_SOCIAL_IMAGE: "https://hosted.test/social.png",
          PRDDD_SUPPORT: "local@example.test",
          OPERATOR_TOKEN: "operator-test-only-and-long-enough-to-decode",
          PRDDD_DOMAIN: "hosted.test",
          PRDDD_AUTH: "email",
          PRDDD_BILLING: "managed",
          // The spec's fixture plans: nothing in code depends on these numbers.
          PLANS:
            '{"free":{"members":3,"prds":3,"privatePrds":3,"publicPrds":null,"guestsPerPrd":5},"paid":[{"name":"team","priceId":"price_team","limits":{"prds":null,"privatePrds":null,"publicPrds":null,"guestsPerPrd":20}}],"graceDays":7}',
          AUTH_SECRET: "a-test-secret-that-signs-no-real-session",
          GITHUB_CLIENT_ID: "",
          GITHUB_CLIENT_SECRET: "",
          GOOGLE_CLIENT_ID: "",
          PRDDD_CLOUDFLARE_CLIENT_ID: "",
          STRIPE_SECRET_KEY: "sk_test_fixture",
          STRIPE_WEBHOOK_SECRET: "whsec_fixture",
          GOOGLE_CLIENT_SECRET: "",
        },
      },
    }),
  ],
  // Alchemy's bundler folds this flag for a deployed Worker, which drops its deploy-time code paths.
  define: { "globalThis.__ALCHEMY_RUNTIME__": "true" },
  // The shared options, `isolate: false` among them. With a fresh module runner per test file, each runner
  // that starts after another file loaded the Worker's imports asks Vitest for that whole import graph at
  // once, and the pool sends it to workerd as one WebSocket message: about 60 MB for worker.test.ts, past
  // workerd's limit, so workerd closes the socket ("Message is too large") and the pool dies. One runner per
  // worker loads each module once, the largest message is then a single module, and each test's stubs are
  // still undone after it.
  test: sharedTest,
}));
