import { UiStruct } from "@effect/ui";
import { PrdSectionId, Step } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Array, Effect, Option, Schema, String, Struct } from "effect";

import { demoTrace } from "../src/demo.ts";
import { init } from "../src/init.ts";
import { MenuAction, menuResultsOf } from "../src/menu.ts";
import { Message } from "../src/message.ts";
import { TraceData, type Model } from "../src/model.ts";
import { cardsOf } from "../src/reader.ts";
import { indexOf, NO_SEARCH, SearchState } from "../src/search.ts";
import { filteredRows, ledgerOf } from "../src/reading.ts";
import { linkRoute } from "../src/route.ts";
import { FocusOutlineEntry, ScrollPrdSection, update } from "../src/update.ts";
import { urlFromString } from "../src/url.ts";
import { KeepOutlineCurrent } from "../src/view/outlineView.ts";
import {
  attr,
  both,
  byRole,
  containing,
  data,
  detailDividerRunning,
  drawnDiff,
  fetchedWholeOf,
  focusedHeading,
  inside,
  prdScrolledTo,
  pushedUrl,
  readerMountedAt,
  resolved,
  viewerScene,
  type ViewerSteps,
} from "./fixtures.ts";

const prd = (id: string) => PrdSectionId.make(id);

/** The viewer as it opens on the demo trace: the reader, the first layout. */
const opened: Model = UiStruct.evolve(init().model, {
  trace: () => TraceData.Success({ data: demoTrace }),
});

const LAUNCH = "prd.launch";
const WORKSPACES = "prd.launch.workspaces";

const outline = byRole("navigation", { name: "Document outline" });
const entry = (id: string) => data("outline-entry", id);
const evidence = byRole("complementary", { name: "Linked implementation" });
const ledger = data("ledger");
const ledgerRows = data("ledger-row");
const layoutButton = (layout: string) => data("layout-button", layout);
const viewStacks = data("view-stacks", "topbar");

/** The reader's mounts: the outline keeps its entry in view, and the PRD pane found `id` at its top. */
const readingMountedAt = (id: string) => (s: ViewerSteps) =>
  s.expectMount(KeepOutlineCurrent()).pipe(prdScrolledTo(id));

/** The PRD pane scrolled to `id`, as the reader asks after a choice in the outline. */
const scrolledTo = (id: string) => (s: ViewerSteps) =>
  s
    .expectExact(ScrollPrdSection.make({ id: prd(id) }))
    .pipe(resolved(ScrollPrdSection, Message.CompletedScrollPrdSection()));

it.effect("the viewer opens on the reader: outline, document and evidence, and no stacks", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .expect(data("reader"))
      .toHaveAttribute("data-layout", "reader")
      .expect(outline)
      .toExist()
      .expect(byRole("region", { name: "PRD" }))
      .toExist()
      .expect(evidence)
      .toExist()
      .expect(byRole("region", { name: "Spec" }))
      .toBeAbsent()
      .expect(byRole("region", { name: "Stacks" }))
      .toBeAbsent()
      .expect(entry("prd.goal"))
      .toHaveAttribute("aria-current", "location")
      .expect(layoutButton("reader"))
      .toHaveAttribute("aria-pressed", "true")
      // The models switch belongs to the stacks.
      .expect(byRole("switch", { name: "Models and reasoning" }))
      .toBeAbsent();
  }),
);

it.effect("choosing a section in the outline brings it up with its work beside it", () =>
  Effect.gen(function* () {
    const { cards } = cardsOf(demoTrace, prd(WORKSPACES));
    assert(Array.length(cards)).toBeGreaterThan(0);
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .click(entry(LAUNCH))
      .pipe(scrolledTo(LAUNCH))
      .expect(entry(LAUNCH))
      .toHaveAttribute("aria-current", "location")
      // The sections under it open in the outline.
      .click(entry(WORKSPACES))
      .pipe(scrolledTo(WORKSPACES))
      .expect(entry(WORKSPACES))
      .toHaveAttribute("aria-current", "location")
      .expect(entry(LAUNCH))
      .toHaveAttribute("data-trail", "")
      .expect(data("evidence-section"))
      .toHaveText("Workspaces and PRDs")
      .expect(inside(evidence, data("evidence-spec")))
      .toHaveCount(Array.length(cards))
      .expect(inside(evidence, data("evidence-task")))
      .toHaveCount(Array.length(Array.flatMap(cards, (card) => card.tasks)));
  }),
);

it.effect("a task in the evidence opens its detail over the reader", () =>
  Effect.gen(function* () {
    const task = Option.getOrThrow(
      Array.head(Array.flatMap(cardsOf(demoTrace, prd(WORKSPACES)).cards, (card) => card.tasks)),
    );
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .click(entry(LAUNCH))
      .pipe(scrolledTo(LAUNCH))
      .click(entry(WORKSPACES))
      .pipe(scrolledTo(WORKSPACES))
      .click(data("evidence-task", task.id))
      .pipe(pushedUrl, focusedHeading, detailDividerRunning, fetchedWholeOf(task), drawnDiff)
      .expect(data("detail-id", task.id))
      .toExist()
      .expect(data("reader"))
      .toHaveAttribute("data-layout", "reader");
  }),
);

it.effect("the ledger keeps the section, filters its rows and opens one to its evidence", () =>
  Effect.gen(function* () {
    const all = ledgerOf(demoTrace, prd(LAUNCH));
    const landed = filteredRows(all.rows, "landed");
    const open = filteredRows(all.rows, "open");
    const row = Option.getOrThrow(
      Array.findFirst(landed, (each) => Array.isReadonlyArrayNonEmpty(each.requirements)),
    );
    const commits = Array.flatMap(row.tasks, (task) => task.commits);
    assert(Array.length(open)).toBeGreaterThan(0);
    assert(Array.length(commits)).toBeGreaterThan(0);
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .click(entry(LAUNCH))
      .pipe(scrolledTo(LAUNCH))
      // The ledger lies over the document, which stays laid out under it, so no scroll is asked for.
      .click(layoutButton("ledger"))
      .expect(ledger)
      .toExist()
      .expect(data("reading-doc"))
      .toHaveAttribute("inert", "")
      .expect(data("ledger-section"))
      .toHaveText("Hosted launch")
      .expect(data("ledger-count"))
      .toHaveText(`${all.landed} of ${all.tasks} tasks landed`)
      .expect(ledgerRows)
      .toHaveCount(Array.length(all.rows))
      .click(data("ledger-filter", "open"))
      .expect(ledgerRows)
      .toHaveCount(Array.length(open))
      .click(data("ledger-filter", "landed"))
      .expect(ledgerRows)
      .toHaveCount(Array.length(landed))
      .click(inside(data("ledger-row", row.key), attr("aria-expanded")))
      .expect(data("ledger-detail", row.key))
      .toExist()
      .expect(inside(data("ledger-detail", row.key), data("ledger-commit")))
      .toHaveCount(Array.length(commits))
      .click(layoutButton("reader"))
      .expect(ledger)
      .toBeAbsent()
      .expect(both(data("reading-doc"), attr("inert")))
      .toBeAbsent();
  }),
);

it.effect("a requirement in an open ledger row opens the reader at it", () =>
  Effect.gen(function* () {
    const row = Option.getOrThrow(
      Array.findFirst(ledgerOf(demoTrace, prd(LAUNCH)).rows, (each) =>
        Array.isReadonlyArrayNonEmpty(each.requirements),
      ),
    );
    const requirement = Option.getOrThrow(Array.head(row.requirements));
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .click(entry(LAUNCH))
      .pipe(scrolledTo(LAUNCH))
      .click(layoutButton("ledger"))
      .click(inside(data("ledger-row", row.key), attr("aria-expanded")))
      .click(data("ledger-requirement", requirement))
      .pipe(scrolledTo(requirement))
      .expect(data("reader"))
      .toHaveAttribute("data-layout", "reader");
  }),
);

it.effect("View stacks shows the three panes, and each way the PRD returns to its section", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .click(entry(LAUNCH))
      .pipe(scrolledTo(LAUNCH))
      .click(viewStacks)
      .pipe(readerMountedAt(LAUNCH), scrolledTo(LAUNCH))
      .expect(byRole("region", { name: "Spec" }))
      .toExist()
      .expect(byRole("region", { name: "Stacks" }))
      .toExist()
      .expect(outline)
      .toBeAbsent()
      .expect(viewStacks)
      .toHaveAttribute("aria-pressed", "true")
      .click(layoutButton("reader"))
      .pipe(readingMountedAt(LAUNCH), scrolledTo(LAUNCH))
      .expect(outline)
      .toExist();
  }),
);

it.effect("the find field lists only the sections it matches", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .type(byRole("searchbox", { name: "Find a section or task" }), "Workspaces and")
      .expect(inside(outline, data("outline-entry")))
      .toHaveCount(1)
      .expect(entry(WORKSPACES))
      .toExist()
      .type(byRole("searchbox", { name: "Find a section or task" }), "no section says this")
      .expect(inside(outline, data("outline-entry")))
      .toBeAbsent()
      .expect(inside(outline, byRole("status")))
      .toHaveText(containing("No section matches"));
  }),
);

it.effect("arrow keys move focus along the outline", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(opened);
    s.pipe(readingMountedAt("prd.goal"))
      .keydown(entry("prd.goal"), "ArrowDown")
      .expectExact(FocusOutlineEntry.make({ id: prd("prd.goal.priorities") }))
      .pipe(resolved(FocusOutlineEntry, Message.CompletedFocusOutlineEntry()))
      .keydown(entry("prd.goal.priorities"), "ArrowUp")
      .expectExact(FocusOutlineEntry.make({ id: prd("prd.goal") }))
      .pipe(resolved(FocusOutlineEntry, Message.CompletedFocusOutlineEntry()));
  }),
);

it.effect("a section with nothing implementing it says so in the evidence and the ledger", () =>
  Effect.gen(function* () {
    const unplanned = UiStruct.evolve(opened, {
      trace: () => TraceData.Success({ data: Struct.evolve(demoTrace, { tasks: () => [] }) }),
    });
    const s = yield* viewerScene(unplanned);
    s.pipe(readingMountedAt("prd.goal"))
      .expect(data("evidence-section"))
      .toHaveText("Goal")
      .expect(inside(evidence, data("evidence-task")))
      .toBeAbsent()
      // With no task in the plan there are no stacks to see from the evidence.
      .expect(data("view-stacks", "evidence"))
      .toBeAbsent()
      .click(layoutButton("ledger"))
      .expect(data("ledger-count"))
      .toBeAbsent()
      .expect(inside(ledger, attr("class", "ledger-empty")))
      .toHaveText(containing("needing no code"));
  }),
);

const urlOf = (path: string) => Option.getOrThrow(urlFromString(`http://localhost:4310${path}`));

it("a link to a stack opens the stacks, and a link to a task keeps the reader", () => {
  const stack = update(opened, Message.ChangedUrl({ url: urlOf("/stack/t263") })).model;
  assert(stack.layout).toBe("stacks");
  const task = update(opened, Message.ChangedUrl({ url: urlOf("/task/t197") })).model;
  assert(task.layout).toBe("reader");
  assert(Array.map(task.detail, (node) => node.id)).toEqual(["t197"]);
  assert(Option.isSome(linkRoute.print([]))).toBe(true);
});

const decodeStep = Schema.decodeUnknownSync(Step);

interface Returned {
  readonly commands?: ReadonlyArray<{ readonly args?: unknown; readonly name: string }>;
}

/** The names of the commands an update asked for. */
const namesOf = (result: Returned) =>
  Array.map(
    Option.getOrElse(Option.fromUndefinedOr(result.commands), () => []),
    (command) => command.name,
  );

/** The first words of a spec section's prose: a passage a link can quote. */
const specQuoteOf = (id: string) =>
  Option.getOrThrow(
    Option.flatMap(
      Array.findFirst(indexOf(demoTrace).content, (each) => each.node.id === id),
      (found) =>
        Option.map(
          Array.findFirst(found.fields, (field) => field.kind === "prose"),
          (field) => Array.join(Array.take(String.split(String.trim(field.text), /\s+/u), 4), " "),
        ),
    ),
  );

it("a link to a passage of a spec section opens the stacks, where its card is", () => {
  const SPEC = "spec.package-layout";
  const link = [decodeStep({ kind: "passage", quote: specQuoteOf(SPEC), section: SPEC })];
  const passage = update(
    opened,
    Message.ChangedUrl({ url: urlOf(Option.getOrThrow(linkRoute.print(link))) }),
  ).model;
  assert(passage.layout).toBe("stacks");
  assert(Option.isSome(passage.reader.maybePassage)).toBe(true);
  assert(passage.detail).toEqual([]);
});

const menuSelection = (model: Model, query: string, id: string) => {
  const menu = update(model, Message.ClickedMenuTrigger()).model;
  const queried = update(menu, Message.ChangedMenuQuery({ query })).model;
  const index = Array.findFirstIndex(
    menuResultsOf(queried),
    ({ action }) => MenuAction.guards.Select(action) && action.node.id === id,
  );
  return update(queried, Message.ClickedMenuResult({ index: Option.getOrThrow(index) }));
};

it("outside the stacks, a task chosen from search opens its detail and a PRD section shows in the reader", () => {
  const task = menuSelection(opened, "t197", "t197");
  assert(Array.map(task.model.detail, (node) => node.id)).toEqual(["t197"]);
  assert(Array.contains(namesOf(task), "ScrollSearchTargets")).toBe(false);
  assert(Array.contains(namesOf(task), "FetchPatch")).toBe(true);

  const inLedger = UiStruct.evolve(opened, { layout: () => "ledger" });
  const section = menuSelection(inLedger, "Workspaces and PRDs", WORKSPACES);
  assert(section.model.layout).toBe("reader");
  assert(Array.contains(namesOf(section), "ScrollSearchTargets")).toBe(true);
});

it("choosing a section in the outline ends a search's preview", () => {
  const { model: searching } = menuSelection(opened, "Workspaces and PRDs", WORKSPACES);
  assert(SearchState.guards.Matches(searching.search)).toBe(true);
  const chosen = update(searching, Message.ClickedOutlineSection({ id: prd("prd.goal") })).model;
  assert(chosen.search).toEqual(NO_SEARCH);
});

it("going to the stacks scrolls back to the section being read, not the pin, and keeps the pin", () => {
  const pinnedElsewhere = UiStruct.evolve(opened, {
    reader: (reader) =>
      UiStruct.evolve(reader, {
        maybeAtTop: () => Option.some(prd(LAUNCH)),
        maybePinned: () => Option.some(prd("prd.goal")),
      }),
  });
  const stacks = update(pinnedElsewhere, Message.ClickedLayout({ layout: "stacks" }));
  assert(
    Array.map(
      Option.getOrElse(Option.fromUndefinedOr(stacks.commands), () => []),
      (command) => [command.name, command.args],
    ),
  ).toEqual([["ScrollPrdSection", { id: prd(LAUNCH) }]]);
  assert(stacks.model.reader.maybePinned).toEqual(Option.some(prd("prd.goal")));
});
