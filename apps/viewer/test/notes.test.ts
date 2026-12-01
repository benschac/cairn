import { UiStruct } from "@effect/ui";
import { LinkFromPath, Note, Link, Sha } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Equal, Option, Order, Result, Schema, String } from "effect";

import { demoTrace } from "../src/demo.ts";
import {
  LineNote,
  itemsOf,
  lineNoteHeadOf,
  lineNotesOf,
  noteAnnotationsOf,
  notesTextOf,
  occurrencesOf,
  parsePatch,
} from "../src/diff.ts";
import { type Loaded } from "../src/links.ts";
import { PatchData } from "../src/model.ts";
import {
  Spot,
  atSection,
  notesFor,
  notesOf,
  ofTask,
  onLinesOf,
  openCountOf,
  orphans,
  type Notes,
} from "../src/notes.ts";
import { loaded, oneCommitTask, wholePathOf } from "./fixtures.ts";

const NOTHING_LOADED: Loaded = { isDemo: false, patches: {}, sessions: {} };

const encode = Schema.encodeSync(LinkFromPath);
const decodeLink = Schema.decodeUnknownSync(Link);

const decodeNote = Schema.decodeUnknownSync(Note);

/** The patch of the task's whole diff: one file, three lines on the new side. */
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

const task = oneCommitTask;
const head = Option.getOrThrow(Array.last(task.commits)).sha;
const wholePath = wholePathOf(task);
const WITH_PATCH: Loaded = {
  ...NOTHING_LOADED,
  patches: { [wholePath]: PatchData.Loaded({ text: PATCH }) },
};

const prdSection = Option.getOrThrow(Array.get(demoTrace.prd.sections, 2)).id;
const specSection = Option.getOrThrow(Array.head(demoTrace.spec.sections)).id;
const unfinished = Option.getOrThrow(
  Array.findFirst(demoTrace.tasks, (each) => each.id !== task.id),
);

const linkOf = (steps: ReadonlyArray<unknown>): string => encode(decodeLink(steps));

const onLine = linkOf([
  { id: task.id, kind: "task" },
  { head, kind: "diff" },
  { kind: "file", path: "src/a.ts" },
  { end: 2, kind: "lines", side: "new", start: 2 },
]);

/** The line `onLine` names, in the task's whole diff. */
const ON_LINE_SPOT = Spot.Line({
  end: 2,
  file: "src/a.ts",
  patch: wholePath,
  side: "new",
  start: 2,
});

const ANCHORS: ReadonlyArray<string> = [
  linkOf([{ id: prdSection, kind: "section" }]),
  linkOf([{ id: specSection, kind: "section" }]),
  linkOf([{ id: task.id, kind: "task" }]),
  linkOf([{ id: unfinished.id, kind: "task" }]),
  linkOf([
    { id: task.id, kind: "task" },
    { kind: "commit", sha: head },
  ]),
  linkOf([{ kind: "stack", root: task.id }]),
  onLine,
  // A section that was deleted, a task the trace does not have, and an address that is no link.
  linkOf([{ id: "spec.gone.away", kind: "section" }]),
  linkOf([
    { id: "spec.gone.away", kind: "section" },
    { id: task.id, kind: "task" },
  ]),
  linkOf([{ id: "t9999", kind: "task" }]),
  "/",
  "not a link at all",
];

/**
 * Where the note on each of `ANCHORS` shows, with the task's patch loaded and without it; none
 * for a note listed with what is missing. A line waits for its patch at the task before it.
 */
const EXPECTED_SPOTS: ReadonlyArray<Option.Option<Spot>> = [
  Option.some(Spot.Section({ id: prdSection })),
  Option.some(Spot.Section({ id: specSection })),
  Option.some(Spot.Task({ id: task.id })),
  Option.some(Spot.Task({ id: unfinished.id })),
  Option.some(Spot.Task({ id: task.id })),
  Option.some(Spot.Task({ id: task.id })),
  Option.some(ON_LINE_SPOT),
  Option.none(),
  Option.none(),
  Option.none(),
  Option.none(),
  Option.none(),
];

const EXPECTED: ReadonlyArray<{
  readonly loaded: Option.Option<Spot>;
  readonly waiting: Option.Option<Spot>;
}> = Array.map(EXPECTED_SPOTS, (spot) => ({
  loaded: spot,
  waiting: Option.map(spot, (each) => (Spot.$is("Line")(each) ? Spot.Task({ id: task.id }) : each)),
}));

interface Fields {
  readonly anchor: string;
  readonly id: string;
  readonly label?: "blocker" | "bug" | "nit" | undefined;
  readonly status?: "open" | "resolved";
  readonly task?: string | null;
}

const noteOf = ({ anchor, id, label, status = "open", task: forTask = null }: Fields): Note =>
  decodeNote({
    anchor,
    at: "2026-11-25T10:00:00.000Z",
    author: "agent:t2",
    body: "It breaks `the spec`.",
    id,
    kind: "review",
    label: label === undefined ? null : { label, probability: 0.9 },
    resolvedAt: status === "resolved" ? "2026-11-25T11:00:00.000Z" : null,
    session: null,
    status,
    task: forTask,
  });

const traceWith = (notes: ReadonlyArray<Note>) =>
  UiStruct.evolve(demoTrace, { notes: () => notes });

const placed = (notes: ReadonlyArray<Note>, loadedData: Loaded = WITH_PATCH, isShowing = false) =>
  notesOf(traceWith(notes), loadedData, isShowing);

const only = (notes: Notes) => Option.getOrThrow(Array.head(notes));

// PROPERTIES

const Pick = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(10_000));

const Drawn = Schema.Struct({
  anchor: Pick,
  isOpen: Schema.Boolean,
  label: Pick,
  isLoaded: Schema.Boolean,
});

const LABELS = [undefined, "blocker", "bug", "nit"] as const;

const fromDrawn = (drawn: ReadonlyArray<typeof Drawn.Type>) =>
  Array.map(drawn, (each, index) =>
    noteOf({
      anchor: Option.getOrThrow(Array.get(ANCHORS, each.anchor % Array.length(ANCHORS))),
      id: `n_note${String.padStart(6, "0")(`${index}`)}`,
      label: Option.getOrThrow(Array.get(LABELS, each.label % Array.length(LABELS))),
      status: each.isOpen ? "open" : "resolved",
    }),
  );

it.prop(
  "every note is placed exactly once, at its anchor or in a missing list",
  [Schema.Array(Drawn).check(Schema.isMaxLength(12)), Schema.Boolean, Schema.Boolean],
  ([drawn, isShowing, isLoaded]) => {
    const notes = fromDrawn(drawn);
    const shown = placed(notes, isLoaded ? WITH_PATCH : NOTHING_LOADED, isShowing);
    const expected = Array.filter(notes, (each) => isShowing || each.status === "open");
    assert(
      Array.sort(
        Array.map(shown, (each) => each.note.id),
        Order.String,
      ),
    ).toEqual(
      Array.sort(
        Array.map(expected, (each) => each.id),
        Order.String,
      ),
    );
    // Each note shows where its anchor says, or is listed with what is missing.
    Array.forEach(shown, (each) => {
      const at = Option.getOrThrow(
        Array.findFirstIndex(ANCHORS, (anchor) => anchor === each.note.anchor),
      );
      const where = Option.getOrThrow(Array.get(EXPECTED, at));
      Option.match(isLoaded ? where.loaded : where.waiting, {
        onNone: () =>
          assert(
            Spot.$is("Missing")(each.spot) && Array.isReadonlyArrayNonEmpty(each.spot.messages),
          ).toBe(true),
        onSome: (spot) => assert(each.spot).toEqual(spot),
      });
    });
  },
);

it.prop(
  "a resolved note is hidden unless the switch is on",
  [Schema.Array(Drawn).check(Schema.isMaxLength(12))],
  ([drawn]) => {
    const notes = fromDrawn(drawn);
    const hidden = placed(notes);
    assert(Array.every(hidden, (each) => each.note.status === "open")).toBe(true);
    assert(Array.length(placed(notes, WITH_PATCH, true))).toBe(Array.length(notes));
    assert(openCountOf(placed(notes, WITH_PATCH, true))).toBe(Array.length(hidden));
  },
);

it.prop(
  "open notes come first, and blockers lead the open ones",
  [Schema.Array(Drawn).check(Schema.isMaxLength(12))],
  ([drawn]) => {
    const shown = placed(fromDrawn(drawn), WITH_PATCH, true);
    const ranks = Array.map(shown, (each): [boolean, boolean] => [
      each.note.status !== "open",
      each.note.label?.label !== "blocker",
    ]);
    // Sorted by (not open, not blocker) already: the order the views list them in.
    assert(ranks).toEqual(Array.sort(ranks, Order.Tuple([Order.Boolean, Order.Boolean])));
  },
);

// WHERE EACH STEP PLACES A NOTE

it("a PRD section and a spec section place a note at their heading and card", () => {
  const shown = placed([
    noteOf({ anchor: linkOf([{ id: prdSection, kind: "section" }]), id: "n_prdsec" }),
    noteOf({ anchor: linkOf([{ id: specSection, kind: "section" }]), id: "n_specsec" }),
  ]);
  assert(Array.map(atSection(shown, prdSection), (each) => each.note.id)).toEqual(["n_prdsec"]);
  assert(Array.map(atSection(shown, specSection), (each) => each.note.id)).toEqual(["n_specsec"]);
});

it("a passage is placed at its section, and one whose text changed lists with its message", () => {
  const gone = placed([
    noteOf({
      anchor: linkOf([
        { kind: "passage", quote: "words nobody ever wrote here", section: prdSection },
      ]),
      id: "n_changed",
    }),
  ]);
  const spot = only(gone).spot;
  assert(Spot.$is("Missing")(spot) && Array.join(spot.messages, " ")).toContain(
    "The passage changed",
  );
  // It is listed under its section, which the link names, since it names no task.
  assert(Array.length(atSection(gone, prdSection))).toBe(1);
});

it("a link that visits two tasks belongs to the one it ends on", () => {
  const shown = placed([
    noteOf({
      anchor: linkOf([
        { id: unfinished.id, kind: "task" },
        { id: task.id, kind: "task" },
      ]),
      id: "n_twotask",
    }),
  ]);
  assert(Array.length(ofTask(shown, task.id))).toBe(1);
  assert(Array.length(ofTask(shown, unfinished.id))).toBe(0);
});

it("a task and a commit place a note on the task's row and chip", () => {
  const shown = placed([
    noteOf({ anchor: linkOf([{ id: task.id, kind: "task" }]), id: "n_taskaa" }),
    noteOf({
      anchor: linkOf([
        { id: task.id, kind: "task" },
        { kind: "commit", sha: head },
      ]),
      id: "n_commitaa",
    }),
  ]);
  assert(Array.map(shown, (each) => each.spot)).toEqual([
    Spot.Task({ id: task.id }),
    Spot.Task({ id: task.id }),
  ]);
  assert(Array.length(ofTask(shown, task.id))).toBe(2);
  assert(Array.length(ofTask(shown, unfinished.id))).toBe(0);
});

it("a note on a done-when statement shows at the heading it sits in", () => {
  const statement = Option.getOrThrow(
    Array.findFirst(demoTrace.prd.statements, (each) =>
      Array.some(demoTrace.prd.sections, (section) => Equal.equals(section.id, each.owner)),
    ),
  );
  const shown = placed([
    noteOf({ anchor: linkOf([{ id: statement.id, kind: "statement" }]), id: "n_stmtaa" }),
  ]);
  assert(only(shown).spot).toEqual(Spot.Section({ id: statement.owner }));
  assert(Array.map(atSection(shown, statement.owner), (each) => each.note.id)).toEqual([
    "n_stmtaa",
  ]);
});

it("lines in a diff place a note on that line of the patch's route", () => {
  const shown = placed([noteOf({ anchor: onLine, id: "n_lineaa" })]);
  assert(only(shown).spot).toEqual(
    Spot.Line({ end: 2, file: "src/a.ts", patch: wholePath, side: "new", start: 2 }),
  );
  assert(Array.map(onLinesOf(shown, wholePath), (each) => each.id)).toEqual(["n_lineaa"]);
  assert(onLinesOf(shown, "/api/diffs/other/route")).toEqual([]);
  // The task's detail still lists it.
  assert(Array.length(ofTask(shown, task.id))).toBe(1);
});

it("lines in a patch that has not arrived place the note by the steps before them", () => {
  const shown = placed([noteOf({ anchor: onLine, id: "n_waiting" })], NOTHING_LOADED);
  assert(only(shown).spot).toEqual(Spot.Task({ id: task.id }));
});

it("lines that are not in the diff are listed under the task with the missing step's message", () => {
  const shown = placed([
    noteOf({
      anchor: linkOf([
        { id: task.id, kind: "task" },
        { head, kind: "diff" },
        { kind: "file", path: "src/a.ts" },
        { end: 90, kind: "lines", side: "new", start: 90 },
      ]),
      id: "n_faraaa",
    }),
  ]);
  const spot = only(shown).spot;
  assert(Spot.$is("Missing")(spot) && Array.join(spot.messages, " ")).toContain("not in");
  assert(Array.length(ofTask(shown, task.id))).toBe(1);
});

it("a note on a deleted section is listed under its task with its missing step", () => {
  const shown = placed([
    noteOf({
      anchor: linkOf([
        { id: "spec.gone.away", kind: "section" },
        { id: task.id, kind: "task" },
      ]),
      id: "n_deleted",
    }),
  ]);
  const spot = only(shown).spot;
  assert(Spot.$is("Missing")(spot) && Array.join(spot.messages, " ")).toContain("it was deleted");
  assert(Array.map(ofTask(shown, task.id), (each) => each.note.id)).toEqual(["n_deleted"]);
  assert(Array.length(orphans(shown))).toBe(0);
});

it("a note through one task to another task's commit is listed under the task that opened", () => {
  const shown = placed([
    noteOf({
      anchor: linkOf([
        { id: unfinished.id, kind: "task" },
        { kind: "commit", sha: head },
      ]),
      id: "n_crossaa",
    }),
  ]);
  assert(Spot.$is("Missing")(only(shown).spot)).toBe(true);
  assert(Array.map(ofTask(shown, unfinished.id), (each) => each.note.id)).toEqual(["n_crossaa"]);
  assert(ofTask(shown, task.id)).toEqual([]);
});

it("a note on a deleted section with no task is an orphan, and its task field names its task", () => {
  const anchor = linkOf([{ id: "spec.gone.away", kind: "section" }]);
  const lost = placed([noteOf({ anchor, id: "n_lostaa" })]);
  assert(Array.length(orphans(lost))).toBe(1);
  const owned = placed([noteOf({ anchor, id: "n_ownedaa", task: task.id })]);
  assert(Array.length(orphans(owned))).toBe(0);
  assert(Array.length(ofTask(owned, task.id))).toBe(1);
});

it("an address that is no link is listed with why", () => {
  const shown = placed([noteOf({ anchor: "not a link at all", id: "n_nolink" })]);
  const spot = only(shown).spot;
  assert(Spot.$is("Missing")(spot) && Array.join(spot.messages, " ")).toContain("not a prddd link");
});

it("a label shows beside the kind only for a note that has one, and blockers come first", () => {
  const shown = placed([
    noteOf({ anchor: onLine, id: "n_plainaa" }),
    noteOf({ anchor: onLine, id: "n_nitaaa", label: "nit" }),
    noteOf({ anchor: onLine, id: "n_blockaa", label: "blocker" }),
  ]);
  assert(Array.map(shown, (each) => each.note.id)).toEqual(["n_blockaa", "n_plainaa", "n_nitaaa"]);
  assert(Array.map(onLinesOf(shown, wholePath), (each) => each.label)).toEqual([
    "blocker",
    null,
    "nit",
  ]);
});

// WHAT THE VIEWS READ

/** An element that holds `value` as its `data-notes` attribute. */
const attributed = (value: string | undefined) => ({
  getAttribute: (name: string) => (name === "data-notes" ? (value ?? null) : null),
});

it("the diff draws the notes on a line as one annotation on the side and line they end on", () => {
  const files = Result.getOrThrow(parsePatch(PATCH)).files;
  const file = Option.getOrThrow(Array.head(files));
  const shown = placed([
    noteOf({ anchor: onLine, id: "n_firstaa" }),
    noteOf({ anchor: onLine, id: "n_secondaa" }),
  ]);
  const lines = onLinesOf(shown, wholePath);
  assert(
    Array.map(noteAnnotationsOf(file, lines), (annotation) => [
      annotation.side,
      annotation.lineNumber,
      Array.map(annotation.metadata.notes, (each) => each.id),
    ]),
  ).toEqual([["additions", 2, ["n_firstaa", "n_secondaa"]]]);
  // Another file's notes, and a list with none, draw nothing.
  assert(
    noteAnnotationsOf(
      file,
      Array.map(lines, (each) => ({ ...each, file: "other.ts" })),
    ),
  ).toEqual([]);
  const occurrences = occurrencesOf([
    { files, session: null, sha: Schema.decodeSync(Sha)(String.repeat(40)("a")) },
  ]);
  assert(
    Array.map(itemsOf(occurrences, {}, Option.none(), 3, lines), (item) =>
      Array.length(item.annotations ?? []),
    ),
  ).toEqual([1]);
  assert(Array.map(itemsOf(occurrences), (item) => Array.length(item.annotations ?? []))).toEqual([
    0,
  ]);
});

it("notesFor gives back the same array until a patch, a session, the switch or the trace changes", () => {
  const withNotes = traceWith([noteOf({ anchor: onLine, id: "n_keptaa" })]);
  const model = UiStruct.evolve(loaded, { patches: () => WITH_PATCH.patches });
  const first = notesFor(withNotes, model);
  assert(notesFor(withNotes, model)).toBe(first);
  assert(
    notesFor(withNotes, UiStruct.evolve(model, { isShowingResolvedNotes: () => true })),
  ).not.toBe(first);
  assert(notesFor(withNotes, UiStruct.evolve(model, { patches: () => ({}) }))).not.toBe(first);
  // A session that arrives is new session data, so the notes are worked out again.
  const withSession = UiStruct.evolve(model, { sessions: () => ({}) });
  const again = notesFor(withNotes, withSession);
  assert(again).not.toBe(first);
  assert(notesFor(withNotes, withSession)).toBe(again);
  assert(notesFor(demoTrace, model)).toEqual([]);
});

it("a line note's head reads its label as a person does", () => {
  const lineNote = Schema.decodeUnknownSync(LineNote);
  const fields = {
    author: "agent:t2",
    body: "It breaks `the spec`.",
    end: 2,
    file: "src/a.ts",
    id: "n_headaa",
    kind: "review",
    side: "new",
    start: 2,
  };
  assert(lineNoteHeadOf(lineNote({ ...fields, label: "breaks_spec", status: "resolved" }))).toBe(
    "review · breaks spec · resolved by agent:t2",
  );
  assert(lineNoteHeadOf(lineNote({ ...fields, label: null, status: "open" }))).toBe(
    "review by agent:t2",
  );
});

it("the line notes survive the attribute the mount reads them from", () => {
  const shown = placed([noteOf({ anchor: onLine, id: "n_attraa", label: "bug" })]);
  const lines = onLinesOf(shown, wholePath);
  assert(notesTextOf([])).toBeUndefined();
  assert(lineNotesOf(attributed(notesTextOf(lines)))).toEqual(lines);
  // An attribute that is missing, or is not a list of notes, holds none.
  assert(lineNotesOf(attributed(undefined))).toEqual([]);
  assert(lineNotesOf(attributed("{ not json"))).toEqual([]);
  assert(Array.every(lines, Schema.is(LineNote))).toBe(true);
});
