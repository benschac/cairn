import { UiStruct } from "@effect/ui";
import { PrdSectionId, SectionId, TaskId } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Option, Result, Schema, Struct } from "effect";

import { FetchPatch, FetchSession } from "../src/command.ts";
import { demoTrace } from "../src/demo.ts";
import { Message } from "../src/message.ts";
import { Screen, TraceData } from "../src/model.ts";
import type { Node } from "../src/trace.ts";
import { ScrollPrdSection, update } from "../src/update.ts";
import { DETAIL_PADDING } from "../src/view/detailView.ts";
import { DETAIL_HANDLE_WIDTH } from "../src/view/dividerView.ts";
import {
  attr,
  both,
  containing,
  data,
  detailDividerRunning,
  inside,
  drawnDiff,
  fetchedWholeOf,
  focusedHeading,
  loaded,
  oneCommitRow,
  oneCommitTask,
  pushedUrl,
  readerMounted,
  resolved,
  sessionWith,
  styled,
  viewerScene,
  type ViewerSteps,
} from "./fixtures.ts";

const reading = UiStruct.evolve(loaded, { screen: () => Screen.Reader() });
const task = (id: string): Node => ({ id: Schema.decodeSync(TaskId)(id), kind: "task" });
const spec = (id: string): Node => ({ id: Schema.decodeSync(SectionId)(id), kind: "section" });
const opened = (...detail: ReadonlyArray<Node>) =>
  UiStruct.evolve(reading, { detail: () => detail });

const escape = (s: ViewerSteps) => s.fireDocument("keydown", { key: "Escape" });

const panel = data("detail");
const heading = attr("id", "detail-heading");
const steps = data("trail-step");

/** A task with one commit, the PRD section its spec section implements, and that spec section. */
const subject = oneCommitTask;
const commit = Option.getOrThrow(Array.head(subject.commits));
const SPEC = oneCommitRow.spec;
const PRD = oneCommitRow.prd;
/** Opening the task asks for its whole diff. */
const fetchedWhole = fetchedWholeOf(subject);
const row = data("task-row", `${SPEC}:${subject.id}`);
const statusLine = data("status-line", PRD);
/** A click that writes the address, then moves focus to the panel's heading. */
const opens = (s: ViewerSteps) => s.pipe(pushedUrl, focusedHeading);

it.effect(
  "clicking a task row opens the panel on that task, heading and focus first, with the reader under it",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted)
        .click(statusLine)
        .pipe(pushedUrl)
        .click(row)
        .pipe(opens, detailDividerRunning, fetchedWhole, drawnDiff)
        .expect(panel)
        .toHaveAttribute("data-detail-id", subject.id)
        .expect(heading)
        .toHaveText(containing(`${subject.id} ${subject.title}`))
        .expect(data("detail-part", "where"))
        .toHaveText(containing(subject.branch))
        .expect(data("detail-part", "where"))
        .toHaveText(containing("Stack "))
        .expect(data("detail-ran"))
        .toHaveText(containing("sonnet"))
        .expect(steps)
        .toHaveCount(1)
        .expect(data("reader-grid"))
        .toExist()
        .expect(data("spec-pane"))
        .toExist();
    }),
);

it.effect(
  "a spec section opened from Traces to is a second step; the first step goes back, Escape closes",
  () =>
    Effect.gen(function* () {
      const first = yield* viewerScene(opened(task(subject.id)));
      first
        .pipe(readerMounted, detailDividerRunning)
        .expect(data("detail-prd", PRD))
        .toExist()
        .click(data("detail-add", `section:${SPEC}`))
        .pipe(opens)
        .expect(panel)
        .toHaveAttribute("data-detail", "section")
        .expect(panel)
        .toHaveAttribute("data-detail-id", SPEC)
        .expect(steps)
        .toHaveCount(2)
        .expect(data("trail-step", "1"))
        .toHaveAttribute("aria-current", "step")
        .click(data("trail-step", "0"))
        .pipe(opens, fetchedWhole, drawnDiff)
        .expect(steps)
        .toHaveCount(1)
        .expect(panel)
        .toHaveAttribute("data-detail-id", subject.id);
      const second = yield* viewerScene(opened(task(subject.id), spec(SPEC)));
      second
        .pipe(readerMounted, detailDividerRunning)
        .expect(steps)
        .toHaveCount(2)
        .pipe(escape, opens, fetchedWhole, drawnDiff)
        .expect(steps)
        .toHaveCount(1)
        .expect(panel)
        .toHaveAttribute("data-detail-id", subject.id)
        .pipe(escape, pushedUrl)
        .expect(panel)
        .toBeAbsent()
        .expect(data("reader-grid"))
        .toExist();
    }),
);

it.effect("the close button empties the trail", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened(task(subject.id), spec(SPEC)));
    s.pipe(readerMounted, detailDividerRunning)
      .click(data("detail-close"))
      .pipe(pushedUrl)
      .expect(panel)
      .toBeAbsent();
  }),
);

/**
 * A task with no commits, so opening it as a step fetches no diff. The test is about the trail,
 * not the code.
 */
const bare = Option.getOrThrow(
  Array.findFirst(demoTrace.tasks, (each) => Array.isReadonlyArrayEmpty(each.commits)),
);

/**
 * The demo trace with t41, which sits on t40, also depending on a task with no commits. No task in
 * the manifest has a parent and another dependency, so the test adds one.
 */
const alsoNeedsBare = UiStruct.evolve(reading, {
  trace: () =>
    TraceData.Success({
      data: UiStruct.evolve(demoTrace, {
        tasks: (tasks) =>
          Array.map(tasks, (each) =>
            each.id === "t41"
              ? UiStruct.evolve(each, {
                  dependsOn: (dependsOn) => Array.append(dependsOn, bare.id),
                })
              : each,
          ),
      }),
    }),
});

it.effect(
  "a task with a parent and another dependency names both, and the dependency opens as a step",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(UiStruct.evolve(alsoNeedsBare, { detail: () => [task("t41")] }));
      s.pipe(readerMounted, detailDividerRunning)
        .expect(data("detail-parent"))
        .toHaveText(containing("on t40"))
        .expect(data("detail-depends"))
        .toHaveText(containing(bare.id))
        .expect(data("detail-add", "task:t40"))
        .toBeAbsent()
        .click(data("detail-add", `task:${bare.id}`))
        .pipe(opens)
        .expect(steps)
        .toHaveCount(2)
        .expect(panel)
        .toHaveAttribute("data-detail-id", bare.id);
    }),
);

it.effect("a task with no parent is from main", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened(task("t8")));
    s.pipe(readerMounted, detailDividerRunning)
      .expect(data("detail-parent"))
      .toHaveText(containing("from main"))
      .expect(data("detail-depends"))
      .toBeAbsent();
  }),
);

it.effect("a gated task shows the reasons for its gate", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened(task("t1")));
    s.pipe(readerMounted, detailDividerRunning).expect(data("drawer-part", "gate")).toExist();
  }),
);

it.effect("a PRD section a task traces to scrolls the PRD pane to it", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened(task(subject.id)));
    s.pipe(readerMounted, detailDividerRunning)
      .click(data("detail-prd", PRD))
      .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()))
      .expect(steps)
      .toHaveCount(1);
    // The trail is not touched: the panel stays open on the task beside the scrolled PRD.
    assert(
      update(opened(task(subject.id)), Message.ClickedTraceSection({ id: PrdSectionId.make(PRD) }))
        .model.detail,
    ).toEqual([task(subject.id)]);
  }),
);

it.effect("a spec section shows its summary, key chips, tasks and judgments", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened(spec("spec.viewer.detail-panel")));
    s.pipe(readerMounted, detailDividerRunning)
      .expect(heading)
      .toHaveText(containing("Detail panel"))
      .expect(data("detail-part", "summary"))
      .toExist()
      .expect(data("detail-key", "Implements"))
      .toExist()
      .expect(data("detail-add", "task:t93"))
      .toExist()
      .expect(data("drawer-part", "judgments"))
      .toExist();
  }),
);

it.effect("a row, then a commit: the code view on that commit, two clicks from the section", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted)
      .click(statusLine)
      .pipe(pushedUrl)
      .click(row)
      .pipe(opens, detailDividerRunning, fetchedWhole, drawnDiff)
      .click(data("detail-commit", commit.sha))
      .pipe(
        pushedUrl,
        resolved(
          FetchPatch,
          Message.ReceivedPatch({ path: `/api/commits/${commit.sha}`, result: Result.succeed("") }),
        ),
        // The diff is keyed by its session once it is read, so the session's arrival draws it again.
        drawnDiff,
        resolved(
          FetchSession,
          Message.ReceivedSession({
            id: `${commit.session}`,
            result: Result.succeed(sessionWith(`${commit.session}`)),
          }),
        ),
        drawnDiff,
      )
      .expect(data("tree-commit", commit.sha))
      .toHaveAttribute("aria-current", "true");
  }),
);

it.effect(
  "the resize handle reaches less far into the panel than its content's padding, so no control sits under it",
  () =>
    Effect.gen(function* () {
      assert(DETAIL_HANDLE_WIDTH / 2).toBeLessThanOrEqual(DETAIL_PADDING);
      const s = yield* viewerScene(opened(task(subject.id)));
      s.pipe(readerMounted, detailDividerRunning)
        .expect(both(data("divider", "detail"), styled("width", `${DETAIL_HANDLE_WIDTH}px`)))
        .toExist()
        .expect(both(data("detail-handle"), styled("left", `-${DETAIL_HANDLE_WIDTH / 2}px`)))
        .toExist()
        .expect(both(data("detail-content"), styled("padding", `12px ${DETAIL_PADDING}px`)))
        .toExist();
    }),
);

/** The drawer's event row at this index of the task's events. */
const events = (index: number) =>
  inside(data("drawer-part", "events"), attr("data-index", `${index}`));

it.effect("a task with many events puts only the first few in the drawer's page", () =>
  Effect.gen(function* () {
    const event = Option.getOrThrow(Array.head(subject.events));
    const withEvents = UiStruct.evolve(opened(task(subject.id)), {
      trace: () =>
        TraceData.Success({
          data: Struct.assign(demoTrace, {
            tasks: Array.map(demoTrace.tasks, (each) =>
              each.id === subject.id
                ? Struct.assign(each, { events: Array.replicate(event, 40) })
                : each,
            ),
          }),
        }),
    });
    const s = yield* viewerScene(withEvents);
    s.pipe(readerMounted, detailDividerRunning)
      .expect(events(0))
      .toHaveAttribute("aria-setsize", "40")
      .expect(events(39))
      .toBeAbsent();
  }),
);
