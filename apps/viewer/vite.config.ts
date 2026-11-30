import { Array, Match, Option, Record, String } from "effect";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

import { sharedTest } from "../../vitest.shared.ts";
import { sourceOfMode } from "./src/source.ts";

/** Vite's mode when a build names none, which is what the site's in-process Alchemy build runs in. */
const DEFAULT_MODE = "production";

/** What Vite's dev server refuses to serve when `server.fs.deny` is not set. */
const VITE_DENIED = [
  ".env",
  ".env.*",
  "*.{crt,pem,key,p12,pfx,cer,der}",
  ".npmrc",
  ".yarnrc.yml",
  "**/.git/**",
];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, ["PRDDD_", "VITEST"]);
  // The same variable and default as the presence server in packages/cli/src/serve.ts.
  const port = Option.getOrElse(Record.get(env, "PRDDD_PRESENCE_PORT"), () => "4310");
  // The mode names the source: `--mode demo`, `serve` (the local source) or `hosted`. Two modes
  // are not named that way. Vitest's own, `test`, runs the viewer as `prd serve` serves it. And a
  // build that runs Vite in process under the default mode, as the site's Alchemy resource does,
  // names its source in `PRDDD_SOURCE`. Any other mode, and a default one with no `PRDDD_SOURCE`,
  // stops the build; a mode that names a source is never overridden.
  const named = Option.orElse(sourceOfMode(mode), () =>
    Option.orElse(
      Option.filter(Record.get(env, "VITEST"), () => mode === "test").pipe(
        Option.flatMap(() => sourceOfMode("serve")),
      ),
      () =>
        Option.filter(Record.get(env, "PRDDD_SOURCE"), () => mode === DEFAULT_MODE).pipe(
          Option.flatMap(sourceOfMode),
        ),
    ),
  );
  const source = Option.getOrThrowWith(
    named,
    () =>
      new Error(
        `The viewer needs a data source: build it with --mode demo, serve or hosted (got "${mode}")`,
      ),
  );
  // The local source has a `prd serve` behind it. The hosted source has a Worker behind it only under
  // `pnpm dev:hosted`, which names its address in `PRDDD_DEV_WORKER`: the API, the sitemap and
  // robots.txt are the Worker's, and its WebSocket upgrades go along. A hosted build with no such
  // variable adds no proxy, and neither does any other mode.
  const worker = Option.filter(Record.get(env, "PRDDD_DEV_WORKER"), String.isNonEmpty);
  const proxied = Match.value(source.kind).pipe(
    Match.when("local", () => ({
      "/api": { target: `http://localhost:${port}` },
      "/presence": { target: `ws://localhost:${port}`, ws: true },
    })),
    Match.when("hosted", () =>
      Option.match(worker, {
        onNone: () => ({}),
        onSome: (target) => ({
          "/api": { target, ws: true },
          "/sitemap.xml": { target },
          "/robots.txt": { target },
        }),
      }),
    ),
    Match.when("demo", () => ({})),
    Match.exhaustive,
  );
  return {
    define: { __PRDDD_SOURCE__: `"${source.kind}"` },
    // The demo's patches and prototypes are static files only the demo serves.
    publicDir: source.kind === "demo" ? "public" : false,
    preview: { proxy: proxied },
    server: {
      allowedHosts: [".trycloudflare.com"],
      proxy: proxied,
      // `pnpm dev:hosted` keeps the Worker's databases and bucket in `.cairn-dev` inside the checkout,
      // which Vite may serve. They are the Worker's to hand out, so Vite refuses them. Setting `deny`
      // replaces Vite's own list, so its entries (the `server.fs.deny` default) are repeated.
      fs: {
        deny: Option.match(worker, {
          onNone: () => VITE_DENIED,
          onSome: () => Array.append(VITE_DENIED, "**/.cairn-dev/**"),
        }),
      },
    },
    test: sharedTest,
  };
});
