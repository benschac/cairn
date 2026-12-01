# Terminal renderer

On November 29, 2026, OpenTUI Core required Node 26.4 or later and experimental FFI. prddd supports Node 24 and runs without experimental flags, so the terminal uses ANSI. Core has framework-independent rendering and offers native packages for macOS, Linux and Windows. On macOS arm64, npm 10.9.8 installed `@opentui/core@0.9.9` and its `core-darwin-arm64` binary on Node 24.18.0 without a build step. npm reported the unsupported Node engine. The Linux and Windows platform packages are published, but native installs on those systems remain unverified. [Runtime support](https://opentui.com/docs/getting-started/runtime-support/) · [Core](https://opentui.com/packages/opentui-core/)

OpenTUI provides an in-memory test renderer. prddd tests the same frame that it draws to a terminal. [Testing](https://opentui.com/docs/test-and-debug/testing/)

## Effect UI on OpenTUI (December 1, 2026)

The owner chose to require Node 26.4 or later, now the LTS line, so OpenTUI's flag is no longer a reason to refuse it. `@effect/ui-opentui` from the pkg.pr.new snapshot of Effect-TS/ui at `87a704b`, the commit the viewer's `@effect/ui` already uses, with `@opentui/core` 0.9.9, installed on macOS arm64 under Node 26.8.2. `src/watch/tui.ts` draws the top line and the stack tree as an `OpenTui.component`, and `test/watch/tui.test.ts` mounts it on OpenTUI's test renderer with the demo trace, checks the frame, moves the selection with `j`, ignores `x` and quits on `q`. The test needs `NODE_OPTIONS=--experimental-ffi`. `src/watch/tui-main.ts` ran it in a real terminal from `prd status --json`. Linux and Windows installs are still unverified.
