import { NotFound } from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema } from "effect";

import worker from "../src/worker.ts";
import { viewerAssets } from "../src/viewer-assets.ts";

// The pool calls the Worker directly: Cloudflare's asset layer, which answers a browser's page load
// before the Worker and sends `runWorkerFirst` paths to it, is not in front of it here. So these tests
// cover what the Worker itself answers, through the `ASSETS` binding over a fixture directory; the
// asset layer's own routing is only seen on a deploy.
const page = "the fixture viewer page";

const get = (path: string, headers: Record<string, string> = {}) =>
  Effect.promise(() => worker.fetch(new Request(`http://hosted.test${path}`, { headers })));
const text = (response: Response) => Effect.promise(() => response.text());

it.effect.prop(
  "a client route answers the viewer's page",
  [Schema.String.check(Schema.isPattern(/^\/(w\/[a-z]{1,12}|shared)$/u))],
  ([path]) =>
    Effect.gen(function* () {
      const response = yield* get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      const body = yield* text(response);
      expect(body).toContain(page);
    }),
);

it.effect("the root answers the page and a file in the bundle answers that file", () =>
  Effect.gen(function* () {
    const root = yield* get("/");
    const rootPage = yield* text(root);
    expect(rootPage).toContain(page);

    const script = yield* get("/assets/app.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    const source = yield* text(script);
    expect(source).toBe('console.log("the fixture viewer bundle");\n');
  }),
);

it.effect("a file that is not in the bundle answers the page, not a 404", () =>
  Effect.gen(function* () {
    const response = yield* get("/assets/missing.js");
    expect(response.status).toBe(200);
    const body = yield* text(response);
    expect(body).toContain(page);
  }),
);

it.effect.prop(
  "an unknown path under /api is NotFound in the error shape and never the page",
  [Schema.String.check(Schema.isPattern(/^[a-z]{1,12}(\/[a-z]{1,12})?$/u))],
  ([path]) =>
    Effect.gen(function* () {
      // Under a segment no route has, so no generated path is a route that answers something else.
      const response = yield* get(`/api/none/${path}`);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain("json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const json = yield* Effect.promise(() => response.json());
      const body = yield* Schema.decodeUnknownEffect(NotFound)(json);
      expect(body.code).toBe("not-found");
    }),
);

it.effect("GET /api/sign-in-ways still answers, in JSON and stored by no cache", () =>
  Effect.gen(function* () {
    const response = yield* get("/api/sign-in-ways");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = yield* Effect.promise(() => response.json());
    expect(body).toEqual({ ways: ["email"] });
  }),
);

it.effect("the viewer's files are revalidated by their ETag and never marked no-store", () =>
  Effect.gen(function* () {
    const responses = yield* Effect.all([get("/w/acme"), get("/assets/app.js")]);
    expect(Array.map(responses, (response) => response.headers.get("cache-control"))).toEqual([
      "public, max-age=0, must-revalidate",
      "public, max-age=0, must-revalidate",
    ]);
    // A client that sends the ETag back is told its copy is current, with no body.
    const revalidated = yield* Effect.forEach(
      [
        ["/w/acme", responses[0]],
        ["/assets/app.js", responses[1]],
      ] as const,
      ([path, response]) => get(path, { "if-none-match": response.headers.get("etag") ?? "" }),
    );
    expect(Array.map(revalidated, (response) => response.status)).toEqual([304, 304]);
    const bodies = yield* Effect.forEach(revalidated, text);
    expect(bodies).toEqual(["", ""]);
  }),
);

it.effect("only a GET gets the page", () =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() =>
      worker.fetch(new Request("http://hosted.test/shared", { method: "POST" })),
    );
    expect(response.status).toBe(404);
  }),
);

// The one setting the pool cannot exercise (see the note at the top): this holds the value that both
// `alchemy.run.ts` and the pool's config read, not the declaration that uses it.
it("the shared asset settings send API and public discovery routes to the Worker first and fall back to the page", () => {
  expect(viewerAssets).toEqual({
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/api/*", "/w/*", "/explore", "/sitemap.xml", "/robots.txt"],
  });
});
