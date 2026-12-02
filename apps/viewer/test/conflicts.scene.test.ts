import { UiStruct } from "@effect/ui";
import { ConflictEvent } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Schema, Struct } from "effect";

import { demoTrace } from "../src/demo.ts";
import { TraceData } from "../src/model.ts";
import type { Node } from "../src/trace.ts";
import { conflictText } from "../src/view/detailView.ts";
import {
  attr,
  data,
  detailDividerRunning,
  inside,
  loaded,
  oneCommitTask,
  readerMounted,
  viewerScene,
} from "./fixtures.ts";
import { Screen } from "../src/model.ts";

const decode = Schema.decodeSync(ConflictEvent);
const conflict = (action: ConflictEvent["action"], extra: object) =>
  decode({
    kind: "conflict",
    ts: "2026-01-01T00:00:00Z",
    taskId: oneCommitTask.id,
    action,
    other: null,
    first: null,
    files: [],
    score: 0.5,
    detail: "",
    ...extra,
  });

const held = conflict("hold", { other: "t12", score: 0.72, files: ["packages/core/src/lint.ts"] });
const told = conflict("notice", { other: "t15", first: "t12", files: ["a.ts"] });
const restacked = conflict("restack", {
  other: "t12",
  conflicted: true,
  files: ["packages/core/src/lint.ts"],
});

const row = (index: number) =>
  inside(data("drawer-part", "events"), attr("data-index", `${index}`));

it.effect("a task's timeline words each conflict event", () =>
  Effect.sync(() => {
    assert(conflictText(held)).toBe("held behind t12 (0.72, packages/core/src/lint.ts)");
    assert(conflictText(told)).toBe("told: t12 lands first (with t15, a.ts)");
    assert(conflictText(restacked)).toBe("restacked onto t12, conflicted in lint.ts");
  }),
);

it.effect("the detail panel shows conflict events in order", () =>
  Effect.gen(function* () {
    const node: Node = { id: oneCommitTask.id, kind: "task" };
    const model = UiStruct.evolve(loaded, {
      screen: () => Screen.Reader(),
      detail: () => [node],
      trace: () =>
        TraceData.Success({
          data: Struct.assign(demoTrace, {
            tasks: Array.map(demoTrace.tasks, (each) =>
              each.id === oneCommitTask.id
                ? Struct.assign(each, { events: [held, told, restacked] })
                : each,
            ),
          }),
        }),
    });
    const s = yield* viewerScene(model);
    s.pipe(readerMounted, detailDividerRunning)
      .expect(row(0))
      .toHaveText(/held behind t12 \(0.72, packages\/core\/src\/lint.ts\)/u)
      .expect(row(1))
      .toHaveText(/told: t12 lands first \(with t15, a.ts\)/u)
      .expect(row(2))
      .toHaveText(/restacked onto t12, conflicted in lint.ts/u);
  }),
);
