import {
  PrdSectionId,
  type SectionStatus,
  type Trace,
  type TraceSection,
  type TraceTask,
} from "@prddd/contract";
import { Array, Option, Schema, String } from "effect";

import type { LedgerFilter } from "./model.ts";
import { cardsOf, countsOf, type Counts } from "./reader.ts";
import { sectionStatusOf } from "./trace.ts";

// The reader and the ledger (`Layout` in model.ts): what the outline lists, what the evidence
// margin and the ledger show of the current section. Pure functions of the trace.

const isPrdSection = Schema.is(PrdSectionId);

/** The outline lists the PRD's sections down to this heading level; the title is the document's. */
const OUTLINE_DEPTH = 3;

/** One section in the outline. */
export interface OutlineEntry {
  readonly id: PrdSectionId;
  readonly title: string;
  readonly level: number;
  /** The heading's line in the PRD: with the ID, a key that two headings with one ID do not share. */
  readonly line: number;
  readonly counts: Counts;
  readonly maybeStatus: Option.Option<SectionStatus>;
  /** The entry the current section is, or sits under, at the outline's depth. */
  readonly isCurrent: boolean;
  /** The current section is under this entry, deeper than it. */
  readonly isOnTrail: boolean;
}

/** The section an item belongs to, or the section itself. */
const sectionOfItem = (trace: Trace, id: PrdSectionId): PrdSectionId =>
  Option.getOrElse(
    Option.flatMap(
      Array.findFirst(trace.prd.items, (item) => String.Equivalence(item.id, id)),
      (item) => Option.liftPredicate(item.section, isPrdSection),
    ),
    () => id,
  );

const parentOf = (trace: Trace, id: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(trace.prd.sections, (section) => section.id === id),
    (section) => Option.fromNullOr(section.parent),
  );

/**
 * The sections from `id` up to the document's title: `id` first, an item's own section next.
 * A cycle in the parents stops at the first repeat.
 */
export const trailOf = (trace: Trace, id: PrdSectionId): ReadonlyArray<string> => {
  const start = sectionOfItem(trace, id);
  const trail: Array<string> = id === start ? [id] : [id, start];
  let maybeNext = parentOf(trace, start);
  // loop: walks parent links up to the root, stopping at a repeat
  while (Option.isSome(maybeNext) && !Array.contains(trail, maybeNext.value)) {
    trail.push(maybeNext.value);
    maybeNext = parentOf(trace, maybeNext.value);
  }
  return trail;
};

const lower = (text: string): string => String.toLowerCase(String.trim(text));

/** Whether the find field's text is in the section's title or ID, or a task of its chain's. */
const matches = (trace: Trace, section: TraceSection, id: PrdSectionId, query: string): boolean => {
  const has = (text: string) => String.includes(query)(String.toLowerCase(text));
  const tasksOfChain = () => {
    const { cards, strays } = cardsOf(trace, id);
    return Array.appendAll(
      Array.flatMap(cards, (card) => card.tasks),
      strays,
    );
  };
  return (
    has(section.title) ||
    has(id) ||
    Array.some(tasksOfChain(), (task) => has(task.id) || has(task.title))
  );
};

/**
 * The outline: the PRD's sections under its title, to `OUTLINE_DEPTH`. With no query, every
 * top-level section shows and a deeper one only under the top-level section the current section
 * is in. With a query, every section it matches shows, at any depth to the outline's.
 */
export const outlineOf = (
  trace: Trace,
  maybeCurrent: Option.Option<PrdSectionId>,
  query: string,
): ReadonlyArray<OutlineEntry> => {
  const trail = Option.match(maybeCurrent, {
    onNone: (): ReadonlyArray<string> => [],
    onSome: (current) => trailOf(trace, current),
  });
  const needle = lower(query);
  const listed = Array.filter(
    trace.prd.sections,
    (section) => section.level > 1 && section.level <= OUTLINE_DEPTH && isPrdSection(section.id),
  );
  // The deepest listed section on the trail is the current entry.
  const maybeCurrentEntry = Array.findFirst(trail, (id) =>
    Array.some(listed, (section) => section.id === id),
  );
  return Array.flatMap(listed, (section) => {
    const id = PrdSectionId.make(section.id);
    const isShown = String.isNonEmpty(needle)
      ? matches(trace, section, id, needle)
      : section.level === 2 ||
        Option.exists(Option.fromNullOr(section.parent), (parent) => Array.contains(trail, parent));
    return isShown
      ? [
          {
            counts: countsOf(trace, id),
            id,
            isCurrent: Option.contains(maybeCurrentEntry, section.id),
            isOnTrail:
              Array.contains(trail, section.id) && !Option.contains(maybeCurrentEntry, section.id),
            level: section.level,
            line: section.line,
            maybeStatus: sectionStatusOf(trace, section.id),
            title: section.title,
          },
        ]
      : [];
  });
};

/** The entry before or after `id` in the outline, if there is one. */
export const neighbourOf = (
  entries: ReadonlyArray<OutlineEntry>,
  id: PrdSectionId,
  isDown: boolean,
): Option.Option<PrdSectionId> =>
  Option.flatMap(
    Array.findFirstIndex(entries, (entry) => entry.id === id),
    (index) => Option.map(Array.get(entries, isDown ? index + 1 : index - 1), (entry) => entry.id),
  );

/** The title a PRD section or item is shown by: a section's title, an item's text. */
export const requirementTextOf = (trace: Trace, id: PrdSectionId): string =>
  Option.getOrElse(
    Option.orElse(
      Option.map(
        Array.findFirst(trace.prd.sections, (section) => String.Equivalence(section.id, id)),
        (section) => section.title,
      ),
      () =>
        Option.map(
          Array.findFirst(trace.prd.items, (item) => String.Equivalence(item.id, id)),
          (item) => item.text,
        ),
    ),
    () => id,
  );

// THE LEDGER

const isLanded = (task: TraceTask): boolean => task.status === "landed";

/** A ledger row's state: every task landed, some still open, or no task at all. */
export type RowState = "landed" | "open" | "empty";

/** The key of the row of tasks that name the section but none of its spec sections. */
export const STRAYS_KEY = "_";

/** One row of the ledger: a spec section that implements the current section, or the strays. */
export interface LedgerRow {
  readonly key: string;
  readonly title: string;
  readonly maybeSummary: Option.Option<string>;
  readonly tasks: ReadonlyArray<TraceTask>;
  readonly landed: number;
  readonly state: RowState;
  /** The PRD sections and items under the current section that this row's work implements. */
  readonly requirements: ReadonlyArray<PrdSectionId>;
}

/** The ledger of a section: its rows, and its tasks counted once however many rows list them. */
export interface Ledger {
  readonly rows: ReadonlyArray<LedgerRow>;
  readonly tasks: number;
  readonly landed: number;
}

/** Whether `id` is `root` or a section or item under it. */
const isUnder =
  (trace: Trace, root: PrdSectionId) =>
  (id: string): boolean =>
    isPrdSection(id) && Array.contains(trailOf(trace, id), root);

const rowOf = (
  key: string,
  title: string,
  maybeSummary: Option.Option<string>,
  tasks: ReadonlyArray<TraceTask>,
  requirements: ReadonlyArray<string>,
): LedgerRow => {
  const landed = Array.length(Array.filter(tasks, isLanded));
  return {
    key,
    landed,
    maybeSummary,
    requirements: Array.filter(Array.dedupe(requirements), isPrdSection),
    state: Array.isReadonlyArrayEmpty(tasks)
      ? "empty"
      : landed === Array.length(tasks)
        ? "landed"
        : "open",
    tasks,
    title,
  };
};

/**
 * The ledger of a PRD section: a row for each spec section in its chain, in the spec's order, and a
 * last row for the tasks that name the section but none of those spec sections. The totals count
 * each task once, though a task that builds two spec sections is in both rows.
 */
export const ledgerOf = (trace: Trace, id: PrdSectionId): Ledger => {
  const { cards, strays } = cardsOf(trace, id);
  const under = isUnder(trace, id);
  const rows = Array.appendAll(
    Array.map(cards, (card) =>
      rowOf(
        card.section.id,
        card.section.title,
        Option.fromNullOr(card.section.summary),
        card.tasks,
        Array.filter(card.section.keys.implements, under),
      ),
    ),
    Array.isReadonlyArrayEmpty(strays)
      ? []
      : [
          rowOf(
            STRAYS_KEY,
            "Tasks without a spec section",
            Option.none(),
            strays,
            Array.filter(
              Array.flatMap(strays, (task) => task.prdSections),
              under,
            ),
          ),
        ],
  );
  const unique = Array.dedupeWith(
    Array.flatMap(rows, (row) => row.tasks),
    (a: TraceTask, b: TraceTask) => a.id === b.id,
  );
  return {
    landed: Array.length(Array.filter(unique, isLanded)),
    rows,
    tasks: Array.length(unique),
  };
};

/** The rows a filter keeps: all of them, those with work open, or those whose work all landed. */
export const filteredRows = (
  rows: ReadonlyArray<LedgerRow>,
  filter: LedgerFilter,
): ReadonlyArray<LedgerRow> =>
  filter === "all" ? rows : Array.filter(rows, (row) => row.state === filter);
