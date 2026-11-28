/// <reference types="vite/client" />

/**
 * The viewer's data source, set by `vite.config.ts` from the build's mode (see `source.ts`). It is
 * replaced by its value when the viewer is built, so a branch on it that is not taken, and what
 * only that branch imports, is not in the bundle.
 */
// oxlint-disable-next-line no-underscore-dangle -- the name the spec gives the build constant, as Vite documents for `define`
declare const __CAIRN_SOURCE__: "demo" | "local" | "hosted";
