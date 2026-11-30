# Terminal renderer

On November 29, 2026, OpenTUI Core required Node 26.4 or later and experimental FFI. prddd supports Node 24 and runs without experimental flags, so the terminal uses ANSI. Core has framework-independent rendering and offers native packages for macOS, Linux and Windows. On macOS arm64, npm 10.9.8 installed `@opentui/core@0.9.9` and its `core-darwin-arm64` binary on Node 24.18.0 without a build step. npm reported the unsupported Node engine. The Linux and Windows platform packages are published, but native installs on those systems remain unverified. [Runtime support](https://opentui.com/docs/getting-started/runtime-support/) · [Core](https://opentui.com/packages/opentui-core/)

OpenTUI provides an in-memory test renderer. prddd tests the same frame that it draws to a terminal. [Testing](https://opentui.com/docs/test-and-debug/testing/)
