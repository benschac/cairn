/**
 * How the Worker serves the hosted viewer's build, shared by `alchemy.run.ts`, which says which
 * directory, and the Workers-pool config, which serves a fixture directory the same way.
 *
 * - A GET that matches no file falls back to the viewer's `index.html`: its routes (`/w/<workspace>`,
 *   `/shared`, `/explore`, ...) live in the browser.
 * - A path under `/api/` runs the Worker first, ahead of the files and the fallback, so the hosted API
 *   answers it and an unknown one is a `NotFound` and never the viewer's page.
 */
export const viewerAssets: {
  readonly notFoundHandling: "single-page-application";
  readonly runWorkerFirst: string[];
} = {
  notFoundHandling: "single-page-application",
  runWorkerFirst: ["/api/*", "/w/*", "/explore", "/sitemap.xml", "/robots.txt"],
};
