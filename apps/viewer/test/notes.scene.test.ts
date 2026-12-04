import { UiStruct } from "@effect/ui";
import { LinkFromPath, Note, PrdSectionId, Link } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Option, Result, Schema } from "effect";

import { demoTrace } from "../src/demo.ts";
import { Message } from "../src/message.ts";
import { PatchData, Screen, TraceData, type Model } from "../src/model.ts";
import { ScrollLinkTargets, update } from "../src/update.ts";
import { FetchSession } from "../src/command.ts";
import {
  both,
  byRole,
  containing,
  data,
  detailDividerRunning,
  drawnDiff,
  inside,
  loaded,
  nth,
  oneCommitRow,
  oneCommitTask,
  pushedUrl,
  readerMountedAt,
  resolved,
  tag,
  unfolded,
  viewerScene,
  wholePathOf,
} from "./fixtures.ts";

const task = oneCommitTask;
const head = Option.getOrThrow(Array.last(task.commits)).sha;
const wholePath = wholePathOf(task);
const sessionId = `${Option.getOrThrow(Array.findFirst(task.commits, (commit) => commit.session !== null)).session}`;
const prd = PrdSectionId.make(oneCommitRow.prd);

const PATCH = Array.join(
  [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    " const a = 1;",
    "+const b = 2;",
    " const c = 3;",
    "",
  ],
  "\n",
);

const encode = Schema.encodeSync(LinkFromPath);
const decodeLink = Schema.decodeUnknownSync(Link);
const linkOf = (steps: ReadonlyArray<unknown>): string => encode(decodeLink(steps));
const decodeNote = Schema.decodeUnknownSync(Note);

const onLine = linkOf([
  { id: task.id, kind: "task" },
  { head, kind: "diff" },
  { kind: "file", path: "src/a.ts" },
  { end: 2, kind: "lines", side: "new", start: 2 },
]);

const noteOf = (
  id: string,
  anchor: string,
  fields: { readonly label?: "blocker" | "nit"; readonly status?: "open" | "resolved" } = {},
): Note =>
  decodeNote({
    anchor,
    at: "2026-11-25T10:00:00.000Z",
    author: "agent:t2",
    body: "It **breaks** `the spec`.",
    id,
    kind: "review",
    label: fields.label === undefined ? null : { label: fields.label, probability: 0.9 },
    resolvedAt: fields.status === "resolved" ? "2026-11-25T11:00:00.000Z" : null,
    session: null,
    status: fields.status ?? "open",
    task: null,
  });

/** The reader with these notes in the trace, the task's detail open and its whole diff loaded. */
const withNotes = (...notes: ReadonlyArray<Note>): Model =>
  UiStruct.evolve(unfolded(loaded), {
    detail: () => [{ id: task.id, kind: "task" }],
    patches: () => ({ [wholePath]: PatchData.Loaded({ text: PATCH }) }),
    reader: (reader) => UiStruct.evolve(reader, { maybePinned: () => Option.some(prd) }),
    screen: () => Screen.Reader(),
    trace: () => TraceData.Success({ data: UiStruct.evolve(demoTrace, { notes: () => notes }) }),
  });

const NOTE = "n_reviewaa";
const diffList = inside(data("detail-code"), data("patch-path"));
const noteIn = (id: string) => both(tag("article"), data("note", id));
const detailNotes = inside(data("detail-part", "notes"), data("note"));
const mountedThrough = readerMountedAt(prd);

it.effect("a review on a diff line is in the mount's data-notes and the task detail", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(withNotes(noteOf(NOTE, onLine)));
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(diffList)
      .toHaveAttribute("data-notes", containing(NOTE))
      .expect(diffList)
      .toHaveAttribute("data-notes", containing('"file":"src/a.ts"'))
      .expect(diffList)
      .toHaveAttribute("data-notes", containing('"start":2'))
      .expect(inside(data("detail-part", "notes"), noteIn(NOTE)))
      .toHaveText(containing("review"))
      .expect(inside(noteIn(NOTE), data("note-body")))
      .toHaveText(containing("It breaks the spec."))
      .expect(inside(inside(noteIn(NOTE), data("note-body")), tag("strong")))
      .toHaveText("breaks")
      .expect(inside(inside(noteIn(NOTE), data("note-body")), tag("code")))
      .toHaveText("the spec");
  }),
);

it.effect("opening the note's link reaches that line in the code view", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(withNotes(noteOf(NOTE, onLine)));
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .click(inside(noteIn(NOTE), data("note-link", NOTE)))
      .pipe(
        pushedUrl,
        resolved(
          FetchSession,
          Message.ReceivedSession({ id: sessionId, result: Result.fail("no session in a test") }),
        ),
        resolved(ScrollLinkTargets, Message.CompletedScrollLinkTargets()),
        drawnDiff,
      )
      .expect(data("code-view", task.id))
      .toExist()
      .expect(data("patch-path"))
      .toHaveAttribute("data-file", "src/a.ts")
      .expect(data("patch-path"))
      .toHaveAttribute("data-lines", "n2")
      .expect(data("patch-path"))
      .toHaveAttribute("data-notes", containing(NOTE));
  }),
);

it.effect(
  "a click on the note's link with a modifier key or another button is left to the browser",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(withNotes(noteOf(NOTE, onLine)));
      const link = inside(noteIn(NOTE), data("note-link", NOTE));
      const primary = { alt: false, button: 0, ctrl: false, meta: false, shift: false, x: 0, y: 0 };
      s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
        .fire(link, "click", { ...primary, meta: true })
        .expectIgnored()
        .fire(link, "click", { ...primary, ctrl: true })
        .expectIgnored()
        .fire(link, "click", { ...primary, button: 1 })
        .expectIgnored()
        .expect(data("code-view", task.id))
        .toBeAbsent();
    }),
);

it("the note's link is an anchor to its anchor, and a click on it opens the link", () => {
  const opened = update(withNotes(noteOf(NOTE, onLine)), Message.ClickedNoteLink({ path: onLine }));
  assert(Screen.guards.Code(opened.model.screen)).toBe(true);
  // An address that is no link opens nothing and says why.
  const refused = update(withNotes(), Message.ClickedNoteLink({ path: "not a link" }));
  assert(Screen.guards.Code(refused.model.screen)).toBe(false);
  assert(Option.isSome(refused.model.maybeLinkNotice)).toBe(true);
});

it.effect("a note on a PRD section has a marker with its count, which opens the notes", () =>
  Effect.gen(function* () {
    const anchor = linkOf([{ id: prd, kind: "section" }]);
    const s = yield* viewerScene(withNotes(noteOf(NOTE, anchor)));
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(data("note-marker", prd))
      .toHaveText("◆ 1")
      .expect(data("note-panel", prd))
      .toBeAbsent()
      .click(data("note-marker", prd))
      .expect(data("note-marker", prd))
      .toHaveAttribute("aria-expanded", "true")
      .expect(inside(data("note-panel", prd), noteIn(NOTE)))
      .toHaveText(containing("agent:t2"))
      .click(data("note-marker", prd))
      .expect(data("note-panel", prd))
      .toBeAbsent();
  }),
);

it.effect("a note whose anchor is no link has no link to open", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(withNotes(noteOf(NOTE, "https://example.com/elsewhere")));
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .click(data("note-marker", "orphans"))
      .expect(noteIn(NOTE))
      .toHaveText(containing("not a prddd link"))
      .expect(inside(noteIn(NOTE), data("note-link")))
      .toBeAbsent();
  }),
);

it.effect("a note on a spec section has its marker beside the card's header", () =>
  Effect.gen(function* () {
    const anchor = linkOf([{ id: oneCommitRow.spec, kind: "section" }]);
    const s = yield* viewerScene(withNotes(noteOf(NOTE, anchor)));
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(inside(data("spec", oneCommitRow.spec), data("note-marker", oneCommitRow.spec)))
      .toHaveText("◆ 1")
      .expect(data("note-marker", prd))
      .toBeAbsent();
  }),
);

it.effect("a task's row and chip show the number of its open notes", () =>
  Effect.gen(function* () {
    const taskLink = linkOf([{ id: task.id, kind: "task" }]);
    const s = yield* viewerScene(
      withNotes(
        noteOf("n_firstaa", taskLink),
        noteOf("n_secondaa", onLine),
        noteOf("n_doneaaa", taskLink, { status: "resolved" }),
      ),
    );
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(inside(data("task-row", `${oneCommitRow.spec}:${task.id}`), data("note-count")))
      .toHaveText("◆ 2")
      .expect(inside(data("task", task.id), data("note-count")))
      .toHaveText("◆ 2")
      .expect(inside(data("task", unrelated.id), data("note-count")))
      .toBeAbsent();
  }),
);

const unrelated = Option.getOrThrow(
  Array.findFirst(demoTrace.tasks, (each) => each.id !== task.id),
);

it.effect("resolved notes are hidden until the switch is on", () =>
  Effect.gen(function* () {
    const taskLink = linkOf([{ id: task.id, kind: "task" }]);
    const s = yield* viewerScene(
      withNotes(
        noteOf("n_openaaa", taskLink),
        noteOf("n_doneaaa", taskLink, { status: "resolved" }),
      ),
    );
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(detailNotes)
      .toHaveCount(1)
      .click(byRole("switch", { name: "Show resolved notes" }))
      .expect(detailNotes)
      .toHaveCount(2)
      .expect(inside(data("task", task.id), data("note-count")))
      .toHaveText("◆ 1")
      .click(byRole("switch", { name: "Show resolved notes" }))
      .expect(detailNotes)
      .toHaveCount(1);
  }),
);

it.effect("a label shows beside its kind, and open notes list blockers first", () =>
  Effect.gen(function* () {
    const taskLink = linkOf([{ id: task.id, kind: "task" }]);
    const s = yield* viewerScene(
      withNotes(
        noteOf("n_plainaa", taskLink),
        noteOf("n_nitaaaa", taskLink, { label: "nit" }),
        noteOf("n_blockaa", taskLink, { label: "blocker" }),
      ),
    );
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(nth(detailNotes, 0))
      .toHaveAttribute("data-note", "n_blockaa")
      .expect(nth(detailNotes, 1))
      .toHaveAttribute("data-note", "n_plainaa")
      .expect(inside(noteIn("n_blockaa"), data("note-label", "blocker")))
      .toHaveText("blocker")
      .expect(inside(noteIn("n_plainaa"), data("note-label")))
      .toBeAbsent();
  }),
);

it.effect("a note on a deleted section shows under the task with its missing step", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(
      withNotes(
        noteOf(
          NOTE,
          linkOf([
            { id: "spec.gone.away", kind: "section" },
            { id: task.id, kind: "task" },
          ]),
        ),
      ),
    );
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(inside(noteIn(NOTE), data("note-missing")))
      .toHaveText(containing("it was deleted"))
      .expect(inside(data("task", task.id), data("note-count")))
      .toHaveText("◆ 1");
  }),
);

it.effect("notes with no place at all are listed at the head of the PRD", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(
      withNotes(noteOf(NOTE, linkOf([{ id: "spec.gone.away", kind: "section" }]))),
    );
    s.pipe(mountedThrough, detailDividerRunning, drawnDiff)
      .expect(inside(data("note-orphans"), data("note-marker", "orphans")))
      .toHaveText("◆ 1")
      .click(data("note-marker", "orphans"))
      .expect(inside(data("note-panel", "orphans"), data("note-missing")))
      .toHaveText(containing("it was deleted"));
  }),
);
