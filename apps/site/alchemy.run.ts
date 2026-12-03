import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "CairnSite",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    // The viewer is a client-only Vite app: a deep link falls back to index.html and boots it.
    const demo = yield* Cloudflare.Website.Vite("Demo", {
      rootDir: "../viewer",
      // Include the generated docs and commit patches in the deployment hash: both are gitignored,
      // so without these a change to what their scripts write would leave the site as it was.
      memo: {
        workspaces: [
          { cwd: "public/docs", exclude: [], lockfile: false },
          { cwd: "public/api", exclude: [], lockfile: false },
          { cwd: "../../packages/core" },
          { cwd: "../../packages/contract" },
        ],
      },
      domain: {
        name: "prddd.com",
        // The demo's first address: old links 301 to prddd.com with their path and query.
        redirects: ["www.prddd.com", "prdtrace.com", "www.prdtrace.com"],
      },
      assets: { notFoundHandling: "single-page-application" },
    });
    // The gateway the planner's API calls go through, for logs and spend (see spec.models).
    // Cloudflare requires authentication on a new gateway, so callers send its token.
    const gateway = yield* Cloudflare.AI.Gateway("Planner", {
      authentication: true,
      collectLogs: true,
    });
    return { url: demo.url, gatewayId: gateway.gatewayId, accountId: gateway.accountId };
  }),
);
