import { decodeLink, Step, type Link, type Note, type TaskId, type Trace } from "@prddd/contract";
import { Array, Data, Option, Order, Result } from "effect";

import { ownerOf, taskOf } from "./codeView.ts";
import type { LineNote } from "./diff.ts";
import { Needs, loadedOf, noticeOf, resolveLink, type Loaded, type OpenedStep } from "./links.ts";
import type { Model } from "./model.ts";
import { patchPathsText } from "./view/diffView.ts";

/**
 * Where a note shows, from the last step of its anchor that resolved (see `spec.viewer.notes`): at
 * a PRD heading or a spec card, on a task's row and chip, on a line of a diff, or, when the anchor
 * does not resolve all the way, in a list with what is missing.
 */
export type Spot = Data.TaggedEnum<{
  Line: {
    readonly end: number;
    readonly file: string;
    /** The route of the patch the lines are in. */
    readonly patch: string;
    readonly side: "new" | "old";
    readonly start: number;
  };
  /** The messages of the steps that did not resolve, as the link notice words them. */
  Missing: { readonly messages: ReadonlyArray<string> };
  /** A heading of the PRD, or a card of the spec. */
  Section: { readonly id: string };
  Task: { readonly id: TaskId };
}>;
export const Spot = Data.taggedEnum<Spot>();

/** One note and where it shows. */
export interface Placed {
  readonly note: Note;
  /** The section the anchor names, when the trace has it: a list item names its heading. */
  readonly maybeSection: Option.Option<string>;
  /** The task the note is about: the one its anchor names, else the one it was written for. */
  readonly maybeTask: Option.Option<TaskId>;
  readonly spot: Spot;
}

/** Every note shown, each placed once, open ones first and blockers first among them. */
export type Notes = ReadonlyArray<Placed>;

export const NO_NOTES: Notes = [];

// WHERE A NOTE IS ABOUT

/** The section a step names: a heading of either document, or the heading a PRD list item sits under. */
const sectionNamed = (trace: Trace, id: string): Option.Option<string> =>
  Option.orElse(
    Option.map(
      Array.findFirst(
        Array.appendAll(trace.prd.sections, trace.spec.sections),
        (section) => section.id === id,
      ),
      (section): string => section.id,
    ),
    () =>
      Option.map(
        Array.findFirst(trace.prd.items, (item) => item.id === id),
        (item): string => item.section,
      ),
  );

/** The section a done-when statement sits in: the heading of its owner. */
const statementSectionOf = (trace: Trace, id: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(trace.prd.statements, (statement) => statement.id === id),
    (statement) => sectionNamed(trace, statement.owner),
  );

/** The task a step is about: a task or the root of a stack, or the owner of a commit. */
const taskOfStep = (trace: Trace, step: Step): Option.Option<TaskId> =>
  Step.match(step, {
    commit: ({ sha }) => Option.map(ownerOf(trace, sha), (task) => task.id),
    diff: () => Option.none(),
    file: () => Option.none(),
    lines: () => Option.none(),
    note: () => Option.none(),
    passage: () => Option.none(),
    section: () => Option.none(),
    segment: ({ root }) => Option.map(taskOf(trace, root), (task) => task.id),
    statement: () => Option.none(),
    stack: ({ root }) => Option.map(taskOf(trace, root), (task) => task.id),
    task: ({ id }) => Option.map(taskOf(trace, id), (task) => task.id),
    turn: () => Option.none(),
  });

/** The section a step names, for a step that names one. */
const sectionOfStep = (trace: Trace, step: Step): Option.Option<string> =>
  Step.match(step, {
    commit: () => Option.none(),
    diff: () => Option.none(),
    file: () => Option.none(),
    lines: () => Option.none(),
    note: () => Option.none(),
    passage: ({ section }) => sectionNamed(trace, section),
    section: ({ id }) => sectionNamed(trace, id),
    segment: () => Option.none(),
    statement: ({ id }) => statementSectionOf(trace, id),
    stack: () => Option.none(),
    task: () => Option.none(),
    turn: () => Option.none(),
  });

/** The routes of the patches a step that opens them reads, as a note on their lines names them. */
const patchOf = (needs: Needs): Option.Option<string> =>
  Needs.guards.Patch(needs) ? Option.some(patchPathsText(needs.paths)) : Option.none();

/** The task of the nearest step before `at` that is about one: what a diff or a file belongs to. */
const taskBefore = (
  trace: Trace,
  opened: ReadonlyArray<OpenedStep>,
  at: number,
): Option.Option<TaskId> =>
  Option.firstSomeOf(
    Array.map(Array.reverse(Array.take(opened, at)), ({ step }) => taskOfStep(trace, step)),
  );

/** The file of the nearest `file` step before `at`. */
const fileBefore = (opened: ReadonlyArray<OpenedStep>, at: number): Option.Option<string> =>
  Array.last(
    Array.filterMap(Array.take(opened, at), ({ step }) =>
      Step.guards.file(step) ? Result.succeed(step.path) : Result.failVoid,
    ),
  );

/** Where the step at `at` places a note; none for a step that places nothing. */
const spotAt = (trace: Trace, opened: ReadonlyArray<OpenedStep>, at: number): Option.Option<Spot> =>
  Option.flatMap(Array.get(opened, at), ({ needs, step }) =>
    Step.match(step, {
      commit: ({ sha }) => Option.map(ownerOf(trace, sha), (task) => Spot.Task({ id: task.id })),
      diff: () => Option.map(taskBefore(trace, opened, at), (id) => Spot.Task({ id })),
      file: () => Option.map(taskBefore(trace, opened, at), (id) => Spot.Task({ id })),
      lines: ({ end, side, start }) =>
        Option.map(
          Option.all({ file: fileBefore(opened, at), patch: patchOf(needs) }),
          ({ file, patch }) => Spot.Line({ end, file, patch, side, start }),
        ),
      note: () => Option.none(),
      passage: ({ section }) =>
        Option.map(sectionNamed(trace, section), (id) => Spot.Section({ id })),
      section: ({ id }) =>
        Option.map(sectionNamed(trace, id), (found) => Spot.Section({ id: found })),
      segment: ({ root }) => Option.map(taskOf(trace, root), (task) => Spot.Task({ id: task.id })),
      statement: ({ id }) =>
        Option.map(statementSectionOf(trace, id), (found) => Spot.Section({ id: found })),
      stack: ({ root }) => Option.map(taskOf(trace, root), (task) => Spot.Task({ id: task.id })),
      task: ({ id }) => Option.map(taskOf(trace, id), (task) => Spot.Task({ id: task.id })),
      turn: () => Option.none(),
    }),
  );

/** The spot of the last step that resolved and places a note. */
const lastSpotOf = (trace: Trace, opened: ReadonlyArray<OpenedStep>): Option.Option<Spot> =>
  Option.firstSomeOf(
    Array.map(Array.reverse(Array.makeBy(Array.length(opened), (at) => at)), (at) =>
      spotAt(trace, opened, at),
    ),
  );

/** What the last of `steps` that names one names. */
const lastNamed = <A>(
  steps: ReadonlyArray<Step>,
  named: (step: Step) => Option.Option<A>,
): Option.Option<A> => Option.firstSomeOf(Array.reverse(Array.map(steps, named)));

const NOTHING_OPENED = "Nothing in the note's anchor opened.";

const STILL_LOADING = "The note's anchor reads a diff or a session that has not arrived.";

const entryOf = (trace: Trace, loaded: Loaded, note: Note): Placed => {
  const decoded = decodeLink(note.anchor);
  const maybeKnownTask = Option.flatMap(Option.fromNullOr(note.task), (id) =>
    Option.map(taskOf(trace, id), (task) => task.id),
  );
  return Result.match(decoded, {
    onFailure: (error): Placed => ({
      maybeSection: Option.none(),
      maybeTask: maybeKnownTask,
      note,
      spot: Spot.Missing({ messages: Option.toArray(noticeOf(Result.fail(error))) }),
    }),
    onSuccess: (link: Link): Placed => {
      const resolution = resolveLink(trace, link, loaded);
      const sectionOf = (step: Step) => sectionOfStep(trace, step);
      const taskOfThe = (step: Step) => taskOfStep(trace, step);
      const messages = Array.map(resolution.missing, (miss) => miss.message);
      const spot = Array.isReadonlyArrayNonEmpty(messages)
        ? Spot.Missing({ messages })
        : Option.getOrElse(lastSpotOf(trace, resolution.resolved), () =>
            Spot.Missing({
              messages: [Option.isSome(resolution.waiting) ? STILL_LOADING : NOTHING_OPENED],
            }),
          );
      // A step that resolved names the note's task and section before one past the first that
      // did not: an anchor through task A to a commit of task B is about A.
      const opened = Array.map(resolution.resolved, ({ step }) => step);
      return {
        maybeSection: Option.orElse(lastNamed(opened, sectionOf), () => lastNamed(link, sectionOf)),
        maybeTask: Option.firstSomeOf([
          lastNamed(opened, taskOfThe),
          lastNamed(link, taskOfThe),
          maybeKnownTask,
        ]),
        note,
        spot,
      };
    },
  });
};

// ORDER

const isOpen = (placed: Placed): boolean => placed.note.status === "open";

const isBlocker = (placed: Placed): boolean =>
  Option.exists(Option.fromNullOr(placed.note.label), ({ label }) => label === "blocker");

/** Open notes before resolved ones, and blockers before the rest of each. The sort is stable. */
const byUrgency: Order.Order<Placed> = Order.combine(
  Order.mapInput(Order.Boolean, (placed: Placed) => !isOpen(placed)),
  Order.mapInput(Order.Boolean, (placed: Placed) => !isBlocker(placed)),
);

/**
 * The notes to show, each placed once. An anchor that does not resolve all the way, or does not
 * decode, is listed with the messages of what is missing, and a step still waiting for its patch
 * or session places the note by the steps before it. Resolved notes are left out unless
 * `isShowingResolved`. Pure.
 */
export const notesOf = (trace: Trace, loaded: Loaded, isShowingResolved: boolean): Notes =>
  Array.sort(
    Array.map(
      Array.filter(trace.notes, (note) => isShowingResolved || note.status === "open"),
      (note) => entryOf(trace, loaded, note),
    ),
    byUrgency,
  );

// WHAT A VIEW READS

/**
 * The notes of a model's trace, as the views read them. The last answer is kept for the trace and
 * what it was worked out from, so a render that changed none of them gets the same array back,
 * which a memoised pane compares by identity.
 */
interface Kept {
  readonly isShowingResolved: boolean;
  readonly notes: Notes;
  readonly patches: Model["patches"];
  readonly sessions: Model["sessions"];
}

const kept = new WeakMap<Trace, Kept>();

export const notesFor = (trace: Trace, model: Model): Notes =>
  Array.isReadonlyArrayEmpty(trace.notes)
    ? NO_NOTES
    : Option.match(
        Option.filter(
          Option.fromNullishOr(kept.get(trace)),
          (last) =>
            last.isShowingResolved === model.isShowingResolvedNotes &&
            last.patches === model.patches &&
            last.sessions === model.sessions,
        ),
        {
          onNone: () => {
            const notes = notesOf(trace, loadedOf(model), model.isShowingResolvedNotes);
            kept.set(trace, {
              isShowingResolved: model.isShowingResolvedNotes,
              notes,
              patches: model.patches,
              sessions: model.sessions,
            });
            return notes;
          },
          onSome: (last) => last.notes,
        },
      );

/** The notes shown at a heading or a card: placed there, or listed under it with nothing else to list under. */
export const atSection = (notes: Notes, id: string): Notes =>
  Array.filter(notes, ({ maybeSection, maybeTask, spot }) =>
    Spot.$is("Section")(spot)
      ? spot.id === id
      : Spot.$is("Missing")(spot) &&
        Option.isNone(maybeTask) &&
        Option.exists(maybeSection, (section) => section === id),
  );

/** The notes that are about a task, wherever they show: its detail lists them, and its row and chip count them. */
export const ofTask = (notes: Notes, id: string): Notes =>
  Array.filter(notes, ({ maybeTask }) => Option.exists(maybeTask, (task) => task === id));

/** The notes with no task and no section the trace has: they have nowhere to be listed but the top of the PRD. */
export const orphans = (notes: Notes): Notes =>
  Array.filter(
    notes,
    ({ maybeSection, maybeTask, spot }) =>
      Spot.$is("Missing")(spot) && Option.isNone(maybeTask) && Option.isNone(maybeSection),
  );

/** How many of the notes are open. */
export const openCountOf = (notes: Notes): number => Array.length(Array.filter(notes, isOpen));

/** The notes on lines of the patch at this route, as the diff's mount takes them. */
export const onLinesOf = (notes: Notes, patch: string): ReadonlyArray<LineNote> =>
  Array.filterMap(notes, ({ note, spot }) =>
    Spot.$is("Line")(spot) && spot.patch === patch
      ? Result.succeed({
          author: note.author,
          body: note.body,
          end: spot.end,
          file: spot.file,
          id: note.id,
          kind: note.kind,
          label: Option.getOrNull(Option.map(Option.fromNullOr(note.label), ({ label }) => label)),
          side: spot.side,
          start: spot.start,
          status: note.status,
        })
      : Result.failVoid,
  );
