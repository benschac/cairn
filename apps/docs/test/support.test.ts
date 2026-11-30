import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, FileSystem, Path } from "effect";
import { buildDocs, buildHostedDocs } from "../scripts/build.ts";

it.layer(NodeServices.layer)("operator support", (t) => {
  t.effect("publishes the configured support destination and rejects an unsafe URL", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, "pages");
      yield* fs.makeDirectory(directory);
      const source = yield* path.fromFileUrl(new URL("../pages/14-support.md", import.meta.url));
      yield* fs.copyFile(source, path.join(directory, "14-support.md"));
      const build = (support: string) =>
        buildDocs(root).pipe(
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromEnvRecord({ CAIRN_SUPPORT: support })),
          ),
        );
      yield* build("https://help.example.org/request(team)");
      const page = yield* fs.readFileString(path.join(root, "dist/support/index.html"));
      expect(page).toContain('href="https://help.example.org/request(team)"');
      expect(page).toContain('href="https://github.com/benschac/prddd/issues"');
      expect(page).not.toContain("<!-- operator-support -->");
      yield* build("https://help.example.org/?a=1&copy;=2");
      const query = yield* fs.readFileString(path.join(root, "dist/support/index.html"));
      expect(query).toContain('href="https://help.example.org/?a=1&amp;copy;=2"');
      const unsafe = yield* Effect.flip(build("javascript:alert(1)"));
      expect(unsafe).toBe("CAIRN_SUPPORT must be an email address or HTTPS URL.");
    }),
  );
  t.effect(
    "reads the operator contact from hosted .env and lets the deployment environment override it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped();
        const root = path.join(directory, "docs");
        yield* fs.makeDirectory(path.join(root, "pages"), { recursive: true });
        yield* fs.makeDirectory(path.join(directory, "hosted"));
        const source = yield* path.fromFileUrl(new URL("../pages/14-support.md", import.meta.url));
        yield* fs.copyFile(source, path.join(root, "pages/14-support.md"));
        yield* fs.writeFileString(
          path.join(directory, "hosted/.env"),
          "CAIRN_SUPPORT=help@example.org\n",
        );
        const check = (values: Record<string, string>, href: string) =>
          Effect.gen(function* () {
            yield* buildHostedDocs(root).pipe(
              Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(values))),
            );
            const html = yield* fs.readFileString(path.join(root, "dist/support/index.html"));
            expect(html).toContain('href="' + href + '"');
          });
        yield* fs.writeFileString(
          path.join(root, "pages/00-viewer.md"),
          "# Viewer\n\n```cairn-viewer\n/section/prd.viewer\n```\n",
        );
        const embedded = (values: Record<string, string>) =>
          buildHostedDocs(root).pipe(
            Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord(values))),
            Effect.flatMap(() => fs.readFileString(path.join(root, "dist/viewer/index.html"))),
          );
        const managed = yield* embedded({});
        expect(managed).toContain('src="https://prdtrace.com/section/prd.viewer"');
        const own = yield* embedded({ VITE_DEMO_ORIGIN: "https://demo.example.org" });
        expect(own).toContain('src="https://demo.example.org/section/prd.viewer"');
        yield* check({}, "mailto:help@example.org");
        yield* check({ CAIRN_SUPPORT: "https://example.org/team" }, "https://example.org/team");
      }),
  );
});
