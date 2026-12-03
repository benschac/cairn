import { UiStruct } from "@effect/ui";
import { TaskId, type Link, type Trace } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Option, Result } from "effect";

import { demoTrace } from "../src/demo.ts";
import { Message } from "../src/message.ts";
import { Screen } from "../src/model.ts";
import {
  ChainRow,
  chainCountsOf,
  chainTasksOf,
  runLabelOf,
  taskChainOf,
} from "../src/task-chain.ts";
import { linkRoute } from "../src/route.ts";
import { FocusDetailHeading, update } from "../src/update.ts";
import { urlFromString } from "../src/url.ts";
import { PressDivider } from "../src/view/dividerView.ts";
import {
  both,
  chainScrolled,
  containing,
  data,
  detailDividerRunning,
  drawnDiff,
  fetchedWholeOf,
  focusedHeading,
  inside,
  loaded,
  oneCommitRow,
  oneCommitTask,
  pushedUrl,
  readerMounted,
  resolved,
  viewerScene,
  type ViewerSteps,
} from "./fixtures.ts";

const reading = UiStruct.evolve(loaded, { screen: () => Screen.Reader() });
const FOCUS = TaskId.make("t246");
const taskOf = (id: string) =>
  Option.getOrThrow(Array.findFirst(demoTrace.tasks, (task) => task.id === id));
const focusTask = taskOf(FOCUS);
const chain = Option.getOrThrow(taskChainOf(demoTrace, FOCUS, {}));
const runs = Array.filterMap(chain.rows, (row) =>
  ChainRow.guards.Run(row) ? Result.succeed(row) : Result.failVoid,
);
const firstRun = Option.getOrThrow(Array.head(runs));
const runTask = Array.headNonEmpty(firstRun.tasks).id;

const escape = (s: ViewerSteps) => s.fireDocument("keydown", { key: "Escape" });
const chip = (id: string) => data("task", id);
const row = (id: string) => data("chain-task", id);
const sideRows = (side: string) => both(data("chain-task"), data("side", side));
const sideRuns = (side: string) => both(data("chain-run"), data("side", side));
const countOf = (side: string, tag: "Run" | "Task") =>
  Array.length(
    Array.filter(chain.rows, (each) =>
      ChainRow.match(each, {
        Run: (run) => tag === "Run" && run.side === side,
        Task: ({ row: task }) => tag === "Task" && task.side === side,
      }),
    ),
  );

/** A click on a chip, or on a task in the column: the detail opens and the column shows. */
const clickedChip = (id: string) => (s: ViewerSteps) =>
  s
    .click(chip(id))
    .pipe(pushedUrl, resolved(FocusDetailHeading, Message.CompletedFocusDetailHeading()))
    .expectMount(PressDivider({ pane: "detail" }))
    .pipe(chainScrolled);

it("t246 needs finished work and pending work, and other tasks need it", () => {
  assert(focusTask.status).toBe("pending");
  assert(Array.isReadonlyArrayEmpty(focusTask.commits)).toBe(true);
  assert(chain.before).toBeGreaterThan(0);
  assert(chain.after).toBeGreaterThan(0);
  assert(Array.isReadonlyArrayNonEmpty(runs)).toBe(true);
});

it.effect(
  "clicking t246's chip opens its detail and shows its chain, with spec summaries and finished runs folded",
  () =>
    Effect.gen(function* () {
      const specId: string = Array.headNonEmpty(focusTask.specSections);
      const spec = Option.getOrThrow(
        Array.findFirst(demoTrace.spec.sections, (section) => section.id === specId),
      );
      const summary = Option.getOrThrow(Option.fromNullOr(spec.summary));
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted)
        .expect(data("chain"))
        .toBeAbsent()
        .pipe(clickedChip(FOCUS))
        .expect(data("detail"))
        .toHaveAttribute("data-detail-id", FOCUS)
        .expect(data("stacks"))
        .toBeAbsent()
        .expect(data("chain"))
        .toHaveAttribute("data-chain", FOCUS)
        .expect(row(FOCUS))
        .toHaveAttribute("data-focus", "")
        .expect(row(FOCUS))
        .toHaveText(containing(focusTask.title))
        .expect(inside(row(FOCUS), data("chain-spec", spec.id)))
        .toHaveText(containing(spec.title))
        .expect(inside(row(FOCUS), data("chain-spec", spec.id)))
        .toHaveText(containing(summary))
        .expect(sideRows("needs"))
        .toHaveCount(countOf("needs", "Task"))
        .expect(sideRuns("needs"))
        .toHaveCount(countOf("needs", "Run"))
        .expect(sideRows("neededBy"))
        .toHaveCount(countOf("neededBy", "Task"))
        .expect(data("chain-run", firstRun.first))
        .toHaveText(containing(runLabelOf(firstRun.tasks)))
        .expect(data("chain-run", firstRun.first))
        .toHaveAttribute("aria-expanded", "false")
        .expect(row(runTask))
        .toBeAbsent()
        .expect(inside(row(FOCUS), data("chain-status")))
        .toHaveText("not started")
        .expect(row(FOCUS))
        .toHaveAttribute("data-task", FOCUS)
        .expect(data("chain-run", firstRun.first))
        .toHaveAttribute(
          "data-holds",
          Array.join(
            Array.map(firstRun.tasks, (task) => task.id),
            " ",
          ),
        )
        .expect(data("chain-counts"))
        .toHaveText(chainCountsOf(chain))
        .expect(data("base-branch"))
        .toExist();
    }),
);

it.effect(
  "a run opens and folds, a task in the column takes the focus, and All stacks or Escape brings back the diagram",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted, clickedChip(FOCUS))
        .click(data("chain-run", firstRun.first))
        .expect(row(runTask))
        .toExist()
        .expect(data("chain-run", firstRun.first))
        .toHaveAttribute("aria-expanded", "true")
        .expect(data("chain-run", firstRun.first))
        .toHaveText(containing("Fold "))
        // Open, the run's own rows stand for its tasks, so the fold bar holds none.
        .expect(data("chain-run", firstRun.first))
        .toHaveAttribute("data-holds", false)
        .click(row(runTask))
        .pipe(
          pushedUrl,
          resolved(FocusDetailHeading, Message.CompletedFocusDetailHeading()),
          chainScrolled,
          fetchedWholeOf(taskOf(runTask)),
          drawnDiff,
        )
        .expect(data("chain"))
        .toHaveAttribute("data-chain", runTask)
        .expect(row(runTask))
        .toHaveAttribute("data-focus", "")
        .expect(data("detail"))
        .toHaveAttribute("data-detail-id", runTask)
        .click(data("all-stacks"))
        .expect(data("chain"))
        .toBeAbsent()
        .expect(data("stacks"))
        .toExist()
        .expect(data("detail"))
        .toHaveAttribute("data-detail-id", runTask);
      const pinned = yield* viewerScene(reading);
      pinned
        .pipe(readerMounted)
        .click(data("status-line", "prd.viewer.stacks"))
        .pipe(pushedUrl, clickedChip(FOCUS))
        // The first Escape closes the panel, the next the chain, and only then is the section unpinned.
        .pipe(escape, pushedUrl)
        .expect(data("detail"))
        .toBeAbsent()
        .expect(data("chain"))
        .toExist()
        .pipe(escape)
        .expect(data("chain"))
        .toBeAbsent()
        .expect(data("status-line", "prd.viewer.stacks"))
        .toHaveAttribute("aria-pressed", "true")
        .pipe(escape, pushedUrl)
        .expect(data("status-line", "prd.viewer.stacks"))
        .toHaveAttribute("aria-pressed", "false");
    }),
);

it.effect("a task row in a spec card opens its detail and leaves the diagram as it was", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted)
      .click(data("status-line", oneCommitRow.prd))
      .pipe(pushedUrl)
      .click(data("task-row", `${oneCommitRow.spec}:${oneCommitTask.id}`))
      .pipe(
        pushedUrl,
        focusedHeading,
        detailDividerRunning,
        fetchedWholeOf(oneCommitTask),
        drawnDiff,
      )
      .expect(data("detail"))
      .toHaveAttribute("data-detail-id", oneCommitTask.id)
      .expect(data("stacks"))
      .toExist()
      .expect(data("chain"))
      .toBeAbsent();
  }),
);

const chained = UiStruct.evolve(reading, {
  reader: (reader) => UiStruct.evolve(reader, { maybeChained: () => Option.some(FOCUS) }),
});
const offChain = Option.getOrThrow(
  Array.findFirst(demoTrace.tasks, (task) => !Array.contains(chainTasksOf(chain), task.id)),
).id;
const opened = (link: Link) =>
  update(
    chained,
    Message.ChangedUrl({
      url: Option.getOrThrow(
        urlFromString(`http://localhost:4310${Option.getOrThrow(linkRoute.print(link))}`),
      ),
    }),
  ).model;

it("opening a stack link puts the diagram back, so the step finds its box", () => {
  const model = opened([{ kind: "stack", root: TaskId.make("t45") }]);
  assert(model.reader.maybeChained).toEqual(Option.none());
  assert(model.reader.maybeFocus).toEqual(Option.some({ kind: "stack", root: TaskId.make("t45") }));
});

it("a task link keeps the chain when it shows the task, and puts the diagram back when not", () => {
  assert(opened([{ id: runTask, kind: "task" }]).reader.maybeChained).toEqual(Option.some(FOCUS));
  assert(opened([{ id: offChain, kind: "task" }]).reader.maybeChained).toEqual(Option.none());
});

/** The chain left after a click on the task's search result. */
const selected = (id: TaskId) =>
  update(
    UiStruct.evolve(chained, {
      maybeMenu: () =>
        Option.some({
          active: 0,
          maybeReturnFocus: Option.none(),
          page: "tasks" as const,
          query: id,
        }),
    }),
    Message.PressedMenuEnter(),
  ).model.reader.maybeChained;

it("a searched task outside the chain puts the diagram back; one in it keeps the chain", () => {
  assert(selected(runTask)).toEqual(Option.some(FOCUS));
  assert(selected(offChain)).toEqual(Option.none());
});

/** The chain left after the trace is refreshed to `trace`. */
const refreshed = (trace: Trace) =>
  update(chained, Message.SettledLoadTrace({ result: Result.succeed(trace) })).model.reader
    .maybeChained;

it("a refreshed trace without the focus clears the chain, so Escape unpins next", () => {
  assert(refreshed(demoTrace)).toEqual(Option.some(FOCUS));
  assert(
    refreshed(
      UiStruct.evolve(demoTrace, {
        tasks: (tasks) => Array.filter(tasks, (task) => task.id !== FOCUS),
      }),
    ),
  ).toEqual(Option.none());
});
