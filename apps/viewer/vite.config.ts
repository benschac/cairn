import { Option, Record } from "effect";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

import { sharedTest } from "../../vitest.shared.ts";
import { sourceOfMode } from "./src/source.ts";

/** Vite's mode when a build names none, which is what the site's in-process Alchemy build runs in. */
const DEFAULT_MODE = "production";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, ["CAIRN_", "VITEST"]);
  // The same variable and default as the presence server in packages/cli/src/serve.ts.
  const port = Option.getOrElse(Record.get(env, "CAIRN_PRESENCE_PORT"), () => "4310");
  // The mode names the source: `--mode demo`, `serve` (the local source) or `hosted`. Two modes
  // are not named that way. Vitest's own, `test`, runs the viewer as `cairn serve` serves it. And a
  // build that runs Vite in process under the default mode, as the site's Alchemy resource does,
  // names its source in `CAIRN_SOURCE`. Any other mode, and a default one with no `CAIRN_SOURCE`,
  // stops the build; a mode that names a source is never overridden.
  const named = Option.orElse(sourceOfMode(mode), () =>
    Option.orElse(
      Option.filter(Record.get(env, "VITEST"), () => mode === "test").pipe(
        Option.flatMap(() => sourceOfMode("serve")),
      ),
      () =>
        Option.filter(Record.get(env, "CAIRN_SOURCE"), () => mode === DEFAULT_MODE).pipe(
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
  // Only the local source has a `cairn serve` behind it to proxy to.
  const proxy = {
    "/api": { target: `http://localhost:${port}` },
    "/presence": { target: `ws://localhost:${port}`, ws: true },
  };
  const proxied = source.kind === "local" ? proxy : {};
  return {
    define: { __CAIRN_SOURCE__: `"${source.kind}"` },
    // The demo's patches and prototypes are static files only the demo serves.
    publicDir: source.kind === "demo" ? "public" : false,
    preview: { proxy: proxied },
    server: {
      allowedHosts: [".trycloudflare.com"],
      proxy: proxied,
    },
    test: sharedTest,
  };
});
