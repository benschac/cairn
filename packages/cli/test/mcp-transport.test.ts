import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema } from "effect";
import { sandbox, withPlatform } from "./equivalence.ts";

import { rawMcp } from "./fixtures/raw-mcp.ts";

Array.forEach(["eof", "SIGTERM", "SIGINT"] as const, (end) => {
  it.live(
    `a negotiated MCP connection exits zero on ${end}`,
    () =>
      Effect.gen(function* () {
        const repo = yield* sandbox;
        const { call, child, exited } = yield* rawMcp(repo.root);
        const result = yield* call(2, "tools/call", { name: "init", arguments: {} });
        const legacy = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            content: Schema.Tuple([
              Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
            ]),
          }),
        )(result);
        expect(legacy.content[0].text).toContain(".cairn/prd.md");
        if (end === "eof") child.stdin.end();
        else child.kill(end);
        const observed = yield* Effect.promise(() => exited);
        expect(observed).toEqual([0, null]);
      }).pipe(Effect.scoped, withPlatform),
    30_000,
  );
});
