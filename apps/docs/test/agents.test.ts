import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Array, Effect, FileSystem, Path, Schema, String } from "effect";
import { tools } from "../../../packages/cli/src/mcp/tools.ts";
import { checkPages } from "../scripts/check-pages.ts";
import { agentToolsTable } from "../scripts/reference.ts";

it.layer(NodeServices.layer)("agent guide", (t) => {
  t.effect(
    "the distributed skill and guide describe every registered tool and reference real commands",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
        const skill = "skill/cairn/SKILL.md";
        const pages = yield* Effect.forEach(
          ["apps/docs/pages/10-agents.md", "packages/cli/" + skill],
          (file) =>
            fs
              .readFileString(path.join(root, file))
              .pipe(Effect.map((markdown) => ({ file, markdown }))),
        );
        yield* checkPages(pages);
        const manifest = yield* fs.readFileString(path.join(root, "packages/cli/package.json"));
        const packaged = yield* Schema.decodeEffect(
          Schema.fromJsonString(Schema.Struct({ files: Schema.Array(Schema.String) })),
        )(manifest);
        expect(packaged.files).toContain(skill);
        const rows = Array.drop(String.split("\n")(agentToolsTable()), 2);
        expect(rows).toHaveLength(Array.length(tools));
        yield* Effect.forEach(tools, ({ descriptor, command, effects }) =>
          Effect.sync(() => {
            const name = "`" + descriptor.name + "`";
            Array.forEach(pages, (page) => expect(page.markdown).toContain(name));
            expect(rows).toContainEqual(
              expect.stringContaining(
                "| " + name + " | `" + command + "` | " + Array.join(effects, ", ") + " |",
              ),
            );
          }),
        );
      }),
  );
});
