import { PrdSectionId, type Trace } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, HashSet, Option, Schema, String } from "effect";

import { demoTrace } from "../src/demo.ts";
import { countsOf } from "../src/reader.ts";
import {
  filteredRows,
  ledgerOf,
  neighbourOf,
  outlineOf,
  trailOf,
  type LedgerRow,
} from "../src/reading.ts";

const prd = (id: string) => PrdSectionId.make(id);

const isPrdSection = Schema.is(PrdSectionId);

/** Every PRD section under the document's title, as the trace lists them. */
const prdSections = Array.filter(
  demoTrace.prd.sections,
  (section) => section.level > 1 && isPrdSection(section.id),
);

const ids = (trace: Trace, depth: number) =>
  Array.map(
    Array.filter(
      trace.prd.sections,
      (section) => section.level === depth && isPrdSection(section.id),
    ),
    (section) => section.id,
  );

/** The distinct tasks across the rows, counted by ID. */
const distinctTasks = (rows: ReadonlyArray<LedgerRow>) =>
  HashSet.size(
    HashSet.fromIterable(Array.flatMap(rows, (row) => Array.map(row.tasks, (task) => task.id))),
  );

it("with nothing current and no query, the outline lists every top-level section and no deeper one", () => {
  const entries = outlineOf(demoTrace, Option.none(), "");
  assert(Array.map(entries, (entry) => entry.id)).toEqual(ids(demoTrace, 2));
  assert(Array.some(entries, (entry) => entry.isCurrent)).toBe(false);
});

it("the current section's entry is the location, its parent is on the trail, and only its siblings open", () => {
  const entries = outlineOf(demoTrace, Option.some(prd("prd.launch.workspaces")), "");
  const current = Array.filter(entries, (entry) => entry.isCurrent);
  assert(Array.map(current, (entry) => entry.id)).toEqual(["prd.launch.workspaces"]);
  assert(
    Array.map(
      Array.filter(entries, (entry) => entry.isOnTrail),
      (entry) => entry.id,
    ),
  ).toEqual(["prd.launch"]);
  const deeper = Array.filter(entries, (entry) => entry.level === 3);
  assert(Array.length(deeper)).toBeGreaterThan(1);
  assert(Array.every(deeper, (entry) => String.startsWith("prd.launch.")(entry.id))).toBe(true);
});

it("an item that is current puts its own section's entry at the location", () => {
  const item = Option.getOrThrow(
    Array.findFirst(demoTrace.prd.items, (each) => each.section === "prd.cli"),
  );
  const entries = outlineOf(demoTrace, Option.some(prd(item.id)), "");
  assert(
    Array.map(
      Array.filter(entries, (entry) => entry.isCurrent),
      (entry) => entry.id,
    ),
  ).toEqual(["prd.cli"]);
  assert(trailOf(demoTrace, prd(item.id))[1]).toBe("prd.cli");
});

it("a query lists the sections whose title, ID or tasks hold it, at any depth", () => {
  const byTitle = outlineOf(demoTrace, Option.none(), "Workspaces and");
  assert(Array.map(byTitle, (entry) => entry.id)).toEqual(["prd.launch.workspaces"]);
  // t306 builds Cloudflare sign-in, under Hosted launch: both list it.
  const byTask = Array.map(outlineOf(demoTrace, Option.none(), "T306"), (entry) => entry.id);
  assert(Array.contains(byTask, prd("prd.launch"))).toBe(true);
  assert(Array.contains(byTask, prd("prd.goal"))).toBe(false);
  assert(outlineOf(demoTrace, Option.none(), "no section says this")).toEqual([]);
});

it("an arrow moves to the entry after or before, and none past either end", () => {
  const entries = outlineOf(demoTrace, Option.none(), "");
  const at = (index: number) => prd(Option.getOrThrow(Array.get(entries, index)).id);
  const [first, second] = [at(0), at(1)];
  assert(neighbourOf(entries, first, true)).toEqual(Option.some(second));
  assert(neighbourOf(entries, second, false)).toEqual(Option.some(first));
  assert(neighbourOf(entries, first, false)).toEqual(Option.none());
  assert(neighbourOf(entries, at(Array.length(entries) - 1), true)).toEqual(Option.none());
});

it("a task that builds two spec sections is in both rows and counted once in the totals", () => {
  const ledger = ledgerOf(demoTrace, prd("prd.launch"));
  const listed = Array.reduce(ledger.rows, 0, (sum, row) => sum + Array.length(row.tasks));
  assert(listed).toBeGreaterThan(ledger.tasks);
  assert(ledger.tasks).toBe(distinctTasks(ledger.rows));
  assert(ledger.tasks).toBe(countsOf(demoTrace, prd("prd.launch")).tasks);
});

it("for every section, the ledger counts each of its tasks once and the filters split its rows", () => {
  Array.forEach(prdSections, ({ id }) => {
    const ledger = ledgerOf(demoTrace, prd(id));
    const landed = filteredRows(ledger.rows, "landed");
    const open = filteredRows(ledger.rows, "open");
    const empty = Array.filter(ledger.rows, (row) => row.state === "empty");
    assert(ledger.tasks).toBe(distinctTasks(ledger.rows));
    assert(ledger.landed).toBeLessThanOrEqual(ledger.tasks);
    assert(filteredRows(ledger.rows, "all")).toEqual(ledger.rows);
    assert(Array.length(landed) + Array.length(open) + Array.length(empty)).toBe(
      Array.length(ledger.rows),
    );
    assert(
      Array.every(landed, (row) => Array.every(row.tasks, (task) => task.status === "landed")),
    ).toBe(true);
    assert(
      Array.every(open, (row) => Array.some(row.tasks, (task) => task.status !== "landed")),
    ).toBe(true);
    // A requirement a row names sits under the section.
    assert(
      Array.every(ledger.rows, (row) =>
        Array.every(row.requirements, (requirement) =>
          Array.contains(trailOf(demoTrace, requirement), id),
        ),
      ),
    ).toBe(true);
  });
});

it("a section no spec section or task implements has an empty ledger", () => {
  const ledger = ledgerOf(demoTrace, prd("prd.goal"));
  assert(ledger).toEqual({ landed: 0, rows: [], tasks: 0 });
});
