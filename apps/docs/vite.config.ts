import { defineConfig } from "vitest/config";
import { sharedTest } from "../../vitest.shared.ts";

export default defineConfig({
  base: "/docs/",
  build: {
    rollupOptions: {
      input: { search: "src/client.ts", docs: "src/docs.css" },
      output: { entryFileNames: "assets/search.js", assetFileNames: "assets/[name][extname]" },
    },
  },
  test: sharedTest,
});
