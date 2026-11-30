# Terminal renderer

On November 29, 2026, OpenTUI Core required Node 26.4 or later and experimental FFI. prddd supports Node 24 and runs without experimental flags, so the terminal uses ANSI. Core has framework-independent rendering and offers native packages for macOS, Linux and Windows. Those platforms were checked against the published support matrix. Cross-platform installation was not tested after the Node requirement failed. [Runtime support](https://opentui.com/docs/getting-started/runtime-support/) · [Core](https://opentui.com/packages/opentui-core/)

OpenTUI provides an in-memory test renderer. prddd tests the same frame that it draws to a terminal. [Testing](https://opentui.com/docs/test-and-debug/testing/)
