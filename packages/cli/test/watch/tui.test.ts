import { Trace } from "@prddd/contract";
import { OpenTuiTest } from "@effect/ui-opentui/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { readFileSync } from "node:fs";

import { WatchTui } from "../../src/watch/tui.ts";

const trace = Schema.decodeSync(Schema.fromJsonString(Trace))(
  readFileSync(new URL("../../../../apps/viewer/src/demo-trace.json", import.meta.url), "utf8"),
);

describe("prd watch on OpenTUI (spike)", () => {
  it.effect("draws the counts and the tree, moves on j and quits on q", () =>
    Effect.gen(function* () {
      const app = yield* OpenTuiTest.mount(WatchTui, { trace }, { width: 100, height: 30 });
      yield* app.settle;
      const frame = app.captureFrame();
      expect(frame).toContain(trace.feature);
      expect(frame).toContain("landed");
      expect(app.root.model()?.selected).toBe(0);
      yield* app.pressKey("j");
      expect(app.root.model()?.selected).toBe(1);
      yield* app.pressKey("x");
      expect(app.root.model()?.selected).toBe(1);
      yield* app.pressKey("q");
      expect(app.setup.renderer.isDestroyed).toBe(true);
    }),
  );
});
