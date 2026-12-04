import { UiStruct } from "@effect/ui";
import { Session, TaskId } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Option, Record, Result, Schema, Struct } from "effect";

import { FetchPatch, FetchSession } from "../src/command.ts";
import { demoTrace } from "../src/demo.ts";
import { Message } from "../src/message.ts";
import { PatchData, Screen, SessionData, TraceData, type Model } from "../src/model.ts";
import { update } from "../src/update.ts";
import plainPatch from "./fixtures/plain.patch?raw";
import {
  both,
  byRole,
  containing,
  data,
  detailDividerRunning,
  drawnDiff,
  focusedHeading,
  inside,
  loaded,
  notContaining,
  nth,
  oneCommitRow,
  oneCommitTask,
  pushedUrl,
  readerMounted,
  resolved,
  styled,
  viewerScene,
  wholePathsOf,
} from "./fixtures.ts";

const reading = UiStruct.evolve(loaded, { screen: () => Screen.Reader() });
const taskId = (id: string) => Schema.decodeSync(TaskId)(id);
const clickedTask = (id: string) => Message.ClickedTask({ id: taskId(id) });

/** A done task with one commit, so its whole diff is that commit's patch. */
const subject = oneCommitTask;
const wholePath = Option.getOrThrow(Array.head(wholePathsOf(subject)));

/** A task with no commits, once pending and once done. */
const bare = Option.getOrThrow(
  Array.findFirst(demoTrace.tasks, (each) => Array.isReadonlyArrayEmpty(each.commits)),
);
const withBare = (status: "pending" | "done") =>
  UiStruct.evolve(reading, {
    trace: () =>
      TraceData.Success({
        data: Struct.evolve(demoTrace, {
          tasks: (tasks) =>
            Array.map(tasks, (each) => (each.id === bare.id ? { ...each, status } : each)),
        }),
      }),
  });

const row = data("task-row", `${oneCommitRow.spec}:${subject.id}`);
const statusLine = data("status-line", oneCommitRow.prd);

const fetchedWhole = resolved(
  FetchPatch,
  Message.ReceivedPatch({ path: wholePath, result: Result.succeed(plainPatch) }),
);

const requested = (model: Model, message: Message) => {
  const next = update(model, message);
  return {
    model: next.model,
    paths: Array.map(
      Array.getSomes(
        Array.map(next.commands ?? [], (command) =>
          command.name === "FetchPatch"
            ? Option.some(
                Schema.decodeUnknownSync(Schema.Struct({ path: Schema.String }))(command.args),
              )
            : Option.none(),
        ),
      ),
      ({ path }) => path,
    ),
  };
};

it.effect(
  "opening a task with commits requests its whole diff and mounts it in a region of 60vh",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted)
        .click(statusLine)
        .pipe(pushedUrl)
        .click(row)
        .pipe(
          pushedUrl,
          focusedHeading,
          detailDividerRunning,
          fetchedWhole,
          fetchedSession,
          drawnDiff,
        )
        .expect(data("detail-code-summary"))
        .toHaveText(containing("1 commit"))
        .expect(data("detail-code-summary"))
        .toHaveText(containing("changed"))
        .expect(both(data("detail-code"), styled("height", "60vh")))
        .toExist()
        .expect(inside(data("detail-code"), data("patch-path")))
        .toHaveAttribute("data-patch-path", wholePath);
    }),
);

it("a route is requested once across two openings, and not at all when the model has it", () => {
  const first = requested(reading, clickedTask(subject.id));
  assert(first.paths).toEqual([wholePath]);
  const loadedBack = update(
    first.model,
    Message.ReceivedPatch({ path: wholePath, result: Result.succeed(plainPatch) }),
  ).model;
  assert(requested(loadedBack, clickedTask(subject.id)).paths).toEqual([]);
  // The code view and the panel share what is loaded: a patch the code view loaded is not fetched.
  const viaCode = update(
    UiStruct.evolve(reading, {
      patches: () => ({ [wholePath]: PatchData.Loaded({ text: plainPatch }) }),
    }),
    clickedTask(subject.id),
  );
  assert(Array.some(viaCode.commands ?? [], (command) => command.name === "FetchPatch")).toBe(
    false,
  );
  // While it is still loading, a second opening asks for nothing either.
  assert(requested(first.model, clickedTask(subject.id)).paths).toEqual([]);
});

it.effect(
  "a failed fetch shows its error in the region and is tried again when the task is shown",
  () =>
    Effect.gen(function* () {
      const failed = update(
        requested(reading, clickedTask(subject.id)).model,
        Message.ReceivedPatch({
          path: wholePath,
          result: Result.fail("The server is not running."),
        }),
      ).model;
      const s = yield* viewerScene(failed);
      // The model already has the task open, so the panel's divider runs from the start.
      s.pipe(readerMounted, detailDividerRunning)
        .click(statusLine)
        .pipe(pushedUrl)
        .click(row)
        .pipe(
          resolved(
            FetchPatch,
            Message.ReceivedPatch({ path: wholePath, result: Result.fail("Still down.") }),
          ),
        )
        .expect(inside(data("detail-code"), byRole("alert")))
        .toHaveText(containing("Still down."));
      assert(requested(failed, clickedTask(subject.id)).paths).toEqual([wholePath]);
    }),
);

it.effect("a pending task with no commits says it has no code yet, and fetches nothing", () =>
  Effect.gen(function* () {
    assert(requested(withBare("pending"), clickedTask(bare.id)).paths).toEqual([]);
    const s = yield* viewerScene(
      UiStruct.evolve(withBare("pending"), { detail: () => [{ id: bare.id, kind: "task" }] }),
    );
    s.pipe(readerMounted, detailDividerRunning)
      .expect(data("detail-code-note"))
      .toHaveText(containing("No code yet. The task has not started."))
      .expect(data("detail-code"))
      .toBeAbsent();
  }),
);

it.effect("a done task with no commits says no commit carries its trailer", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(
      UiStruct.evolve(withBare("done"), { detail: () => [{ id: bare.id, kind: "task" }] }),
    );
    s.pipe(readerMounted, detailDividerRunning)
      .expect(data("detail-code-note"))
      .toHaveText(containing("Cairn-Task trailer"));
  }),
);

// SESSION

const sessionId = `${Option.getOrThrow(Array.last(subject.commits)).session}`;

const prompt = {
  at: "2026-11-25T10:00:00.000Z",
  id: "p1",
  kind: "prompt",
  text: Array.join(
    Array.makeBy(8, (index) => `prompt line ${index + 1}`),
    "\n",
  ),
};
const toolTurn = (index: number) => ({
  at: "2026-11-25T10:00:02.000Z",
  edits: [],
  failed: false,
  id: `c${index}`,
  input: "ls",
  kind: "tool",
  name: "Bash",
  output: "a.ts",
  target: `target-${index}`,
});
const session = Schema.decodeUnknownSync(Session)({
  format: "claude-code",
  id: sessionId,
  notes: [],
  redactions: {},
  skipped: 0,
  taskId: subject.id,
  turns: Array.prepend(Array.makeBy(15, toolTurn), prompt),
  version: 1,
});

const fetchedSession = resolved(
  FetchSession,
  Message.ReceivedSession({ id: sessionId, result: Result.succeed(session) }),
);

const withSession = UiStruct.evolve(reading, {
  detail: () => [{ id: subject.id, kind: "task" }],
  sessions: () => ({ [sessionId]: SessionData.Loaded({ session }) }),
});

const sessionRequests = (model: Model, message: Message) =>
  Array.filter(update(model, message).commands ?? [], (command) => command.name === "FetchSession");

it("a session is requested once across two openings, and not when the model has it", () => {
  const first = update(reading, clickedTask(subject.id));
  assert(Array.some(first.commands ?? [], (command) => command.name === "FetchSession")).toBe(true);
  assert(Record.get(first.model.sessions, sessionId)).toEqual(Option.some(SessionData.Loading()));
  assert(
    Array.map(
      Array.filter(first.commands ?? [], (command) => command.name === "FetchSession"),
      (command) => command.args,
    ),
  ).toEqual([{ id: sessionId }]);
  assert(sessionRequests(first.model, clickedTask(subject.id))).toEqual([]);
  assert(sessionRequests(withSession, clickedTask(subject.id))).toEqual([]);
});

it("a failed session is fetched again when the task is shown", () => {
  const failed = update(
    update(reading, clickedTask(subject.id)).model,
    Message.ReceivedSession({ id: sessionId, result: Result.fail("down") }),
  ).model;
  assert(Array.length(sessionRequests(failed, clickedTask(subject.id)))).toBe(1);
});

it.effect("the panel shows the prompt, twelve tool lines and the count of the rest", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(withSession);
    s.pipe(readerMounted, detailDividerRunning)
      .expect(inside(data("detail-part", "session"), data("session-prompt")))
      .toHaveText(containing("prompt line 6"))
      .expect(inside(data("detail-part", "session"), data("session-prompt")))
      .toHaveText(notContaining("prompt line 7"))
      .expect(nth(data("session-tool"), 11))
      .toHaveText(containing("Bash target-11"))
      .expect(data("session-more"))
      .toHaveText(containing("... 3 more tool calls"))
      .expect(data("detail-open-session"))
      .toHaveText(containing("Open the session"));
  }),
);

it("Open the session opens the code view on the latest commit", () => {
  const latest = Option.getOrThrow(Array.last(subject.commits));
  const opened = update(
    withSession,
    Message.ClickedOpenCode({ id: subject.id, maybeSha: Option.some(latest.sha) }),
  ).model;
  assert(Screen.guards.Code(opened.screen)).toBe(true);
});
