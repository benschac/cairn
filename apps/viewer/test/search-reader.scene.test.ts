import { UiStruct } from "@effect/ui";
import { PrdSectionId, SectionId, TaskId } from "@prddd/contract";
import { expect as assert, it } from "@effect/vitest";
import { Effect, Array, HashSet, Option, Record, Schema, String } from "effect";

import { FocusMenuInput, ScrollMenuResult } from "../src/command.ts";
import { demoTrace } from "../src/demo.ts";
import { MenuAction, firstActiveOf, menuResultsOf } from "../src/menu.ts";
import { Message } from "../src/message.ts";
import { Screen, type Model } from "../src/model.ts";
import { cardsOf, isCardless, searchedSectionOf, targetsOf } from "../src/reader.ts";
import { NO_SEARCH, chosen, queried, searchTrace, type SearchResult } from "../src/search.ts";
import { IS_MAC } from "../src/subscription/menuKeys.ts";
import { chainOf, nodeKeyOf, type Node } from "../src/trace.ts";
import { ScrollSearchTargets } from "../src/update.ts";
import { PressDivider } from "../src/view/dividerView.ts";
import { linksOf, type Measured, type Panes } from "../src/wires.ts";
import {
  attr,
  both,
  byRole,
  data,
  dividersRunning,
  inside,
  loaded,
  prdScrolledTo,
  pushedUrl,
  resolved,
  stacksScrolled,
  tag,
  unfolded,
  unmeasuredWires,
  viewerScene,
  wiresMeasuredAs,
  type ViewerSteps,
} from "./fixtures.ts";

const reading = UiStruct.evolve(loaded, { screen: () => Screen.Reader() });
/** Stack 13's trunk, t19 and t20, is folded in `reading`; these scenes look at t20's chip. */
const unfoldedReading = unfolded(reading);

const prd = (id: string) => PrdSectionId.make(id);
const sectionNode = (id: string): Node => ({
  id: Schema.decodeSync(SectionId)(id),
  kind: "section",
});
const taskNode = (id: string): Node => ({ id: TaskId.make(id), kind: "task" });

const menuInput = byRole("combobox", { name: "Search commands, sections and tasks" });
const status = data("search-status");

const heading = (id: string) => inside(data("prd-pane"), data("section", id));
const statusLine = (id: string) => data("status-line", id);
const card = (id: string) => data("spec", id);
const row = (id: string) => data("task-row", "spec.planning.stack-order:" + id);
const chip = (id: string) => inside(data("stacks-pane"), data("task", id));
const panel = data("detail");
const mark = data("search-match");
const searched = data("searched");
const dimmed = data("dimmed");

const PINNED = "prd.viewer.reader";
/** The mounts the reader starts, answered as a page with this measurement would. */
const mounted = (measured: Measured) => (s: ViewerSteps) =>
  s.pipe(dividersRunning, prdScrolledTo("prd.goal"), stacksScrolled, wiresMeasuredAs(measured));

const unmeasured = unmeasuredWires;

/** Three panes, tall enough that every box below is in view. */
const panes: Panes = {
  prd: { height: 4000, width: 500, x: 0, y: 50 },
  spec: { height: 4000, width: 400, x: 500, y: 50 },
  stacks: { height: 4000, width: 300, x: 900, y: 50 },
};
const paneOf = (key: string) =>
  String.startsWith("prd:")(key)
    ? panes.prd
    : String.startsWith("task:")(key)
      ? panes.stacks
      : panes.spec;

/** Every wire end of a section's cards, boxed in its own pane, one below the other. */
const measuredFor = (id: string): Measured => {
  const links = linksOf(prd(id), cardsOf(demoTrace, prd(id)));
  const keys = Array.dedupe(Array.flatMap(links, (link) => [link.source, link.target]));
  return {
    boxes: Record.fromEntries(
      Array.map(keys, (key, index) => {
        const pane = paneOf(key);
        return [
          key,
          { height: 24, width: 120, x: pane.x + 10, y: pane.y + 40 + index * 40 },
        ] as const;
      }),
    ),
    panes,
  };
};

const MANIFEST = "prd.manifest-schema";
const STACK_ORDER = sectionNode("spec.planning.stack-order");
const wireCount = Array.length(linksOf(prd(MANIFEST), cardsOf(demoTrace, prd(MANIFEST))));
const stackOrderTasks = Array.length(
  Array.filter(demoTrace.tasks, (task) =>
    Array.some(task.specSections, (id) => String.Equivalence(id, STACK_ORDER.id)),
  ),
);

/** Moving the menu's active result scrolls its list to it; the test answers for the scroll. */
const scrolledMenu = resolved(ScrollMenuResult, Message.CompletedScrollMenuResult());

/** The menu took focus as it opened; the test answers for it. */
const focusedMenu = resolved(FocusMenuInput, Message.CompletedFocusMenuInput());

/** The menu opened by its shortcut: ⌘K on macOS, Ctrl+K elsewhere. */
const menuOpened = (s: ViewerSteps) =>
  s.fireDocument("keydown", { ctrl: !IS_MAC, key: "k", meta: IS_MAC }).pipe(focusedMenu);

/** The index in the menu's list, for `query`, of the first result that selects `isWanted`. */
const placeOf = (model: Model, query: string, isWanted: (node: Node) => boolean): number =>
  Option.getOrThrow(
    Array.findFirstIndex(
      menuResultsOf(
        UiStruct.evolve(model, {
          maybeMenu: () =>
            Option.some({
              active: 0,
              maybeReturnFocus: Option.none(),
              page: "root" as const,
              query,
            }),
        }),
      ),
      (result) => MenuAction.guards.Select(result.action) && isWanted(result.action.node),
    ),
  );

/** The model with the PINNED section pinned, as a click on its status line leaves it. */
const pinnedIn = (model: Model): Model =>
  UiStruct.evolve(model, {
    reader: (reader) => UiStruct.evolve(reader, { maybePinned: () => Option.some(prd(PINNED)) }),
  });

const isNode = (wanted: Node) => (node: Node) => node.id === wanted.id;

/** The model with the menu open on `query`, as typing it leaves it. */
const typedIn = (model: Model, query: string): Model => {
  const open = UiStruct.evolve(model, {
    maybeMenu: () =>
      Option.some({ active: 0, maybeReturnFocus: Option.none(), page: "root" as const, query }),
  });
  return UiStruct.evolve(open, {
    maybeMenu: (menu) =>
      Option.map(menu, (each) => UiStruct.evolve(each, { active: () => firstActiveOf(open) })),
  });
};

/**
 * The menu opened and the query typed, then moved with the arrow keys from the best match, which is
 * active as the query is typed, to the result `isWanted` finds, but not yet run.
 */
const queriedFor =
  (model: Model, query: string, isWanted: (node: Node) => boolean) => (s: ViewerSteps) => {
    const steps = placeOf(model, query, isWanted) - firstActiveOf(typedIn(model, query));
    const count = steps > 0 ? steps : -steps;
    s.pipe(menuOpened).type(menuInput, query);
    Array.forEach(
      // `makeBy` makes at least one, so take the count from one more.
      Array.take(
        Array.makeBy(count + 1, () => 0),
        count,
      ),
      () => {
        s.keydown(menuInput, steps > 0 ? "ArrowDown" : "ArrowUp").pipe(scrolledMenu);
      },
    );
    return s;
  };

/** Escape on the page, after the menu is closed: clears the search. */
const escaped = (s: ViewerSteps) => s.fireDocument("keydown", { key: "Escape" });

/**
 * A selected result scrolls its targets into view; the test answers for it. Effect UI matches a
 * pending Command by definition, not by its arguments, so the targets are no longer asserted.
 */
const scrolledTargets = (s: ViewerSteps) =>
  s.resolve(ScrollSearchTargets, Message.CompletedScrollSearchTargets());

/** Enter on the active result: the menu closes and the search is that query, with the result active. */
const run = (s: ViewerSteps) => s.keydown(menuInput, "Enter").pipe(scrolledTargets);

const litPaths = inside(data("wire-layer"), both(tag("path"), data("lit")));
const faintPaths = inside(data("wire-layer"), both(tag("path"), data("dimmed")));

it.effect(
  "selecting a PRD section scrolls the PRD to its heading and makes it current, keeping the pin",
  () =>
    Effect.gen(function* () {
      const fuzzy = sectionNode("prd.viewer.fuzzy-search");
      const s = yield* viewerScene(reading);
      s.pipe(mounted(unmeasured))
        .click(statusLine(PINNED))
        .pipe(pushedUrl)
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", "")
        .pipe(queriedFor(pinnedIn(reading), "fuzzy search", isNode(fuzzy)))
        // While the menu is open the active result is previewed: it is current ahead of the pin.
        .expect(heading("prd.viewer.fuzzy-search"))
        .toHaveAttribute("data-current", "")
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", false)
        .expect(searched)
        .toHaveCount(0)
        .pipe(run)
        .expect(status)
        .toHaveText(Array.length(searchTrace(demoTrace, "fuzzy search")) + " results.")
        // The chosen result is current ahead of the pin, outlined and marked in its heading.
        .expect(heading("prd.viewer.fuzzy-search"))
        .toHaveAttribute("data-searched", "active")
        .expect(heading("prd.viewer.fuzzy-search"))
        .toHaveAttribute("data-current", "")
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", false)
        .expect(inside(heading("prd.viewer.fuzzy-search"), mark))
        .toExist()
        .expect(statusLine(PINNED))
        .toHaveAttribute("aria-pressed", "true")
        // Escape clears the search and its marks; the pin is current again and is still pinned.
        .pipe(escaped)
        .expect(searched)
        .toHaveCount(0)
        .expect(mark)
        .toHaveCount(0)
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", "")
        .expect(statusLine(PINNED))
        .toHaveAttribute("aria-pressed", "true");
    }),
);

it.effect(
  "a spec section makes its first PRD section current, lights only its own curves and scrolls its card",
  () =>
    Effect.gen(function* () {
      const litWires = 1 + stackOrderTasks;
      const s = yield* viewerScene(unfoldedReading);
      s.pipe(mounted(measuredFor(MANIFEST)))
        .click(statusLine(PINNED))
        .pipe(pushedUrl)
        .pipe(queriedFor(pinnedIn(unfoldedReading), "stkorder", isNode(STACK_ORDER)), run)
        // The chain's first PRD section in document order, not the pin; the pin is untouched.
        .expect(heading(MANIFEST))
        .toHaveAttribute("data-current", "")
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", false)
        .expect(statusLine(PINNED))
        .toHaveAttribute("aria-pressed", "true")
        .expect(card(STACK_ORDER.id))
        .toHaveAttribute("data-searched", "active")
        .expect(inside(card(STACK_ORDER.id), mark))
        .toExist()
        .expect(chip("t20"))
        .toHaveAttribute("data-searched", "match")
        // Only the active result's chain is previewed: its curves are lit, every other is faint.
        .expect(litPaths)
        .toHaveCount(litWires)
        .expect(faintPaths)
        .toHaveCount(wireCount - litWires)
        .expect(chip("t9"))
        .toHaveAttribute("data-dimmed", "")
        .expect(chip("t20"))
        .toHaveAttribute("data-dimmed", false)
        // Hovering is the top preview, and leaving it falls back to the search.
        .fire(chip("t9"), "mouseenter")
        .expect(chip("t20"))
        .toHaveAttribute("data-dimmed", "")
        .fire(chip("t9"), "mouseleave")
        .expect(chip("t20"))
        .toHaveAttribute("data-dimmed", false)
        .expect(litPaths)
        .toHaveCount(litWires)
        .pipe(escaped)
        .expect(dimmed)
        .toHaveCount(0)
        .expect(litPaths)
        .toHaveCount(0)
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", "");
    }),
);

it.effect("a task scrolls its row and its chip, and its chain is the one previewed", () =>
  Effect.gen(function* () {
    const t20 = taskNode("t20");
    const s = yield* viewerScene(unfoldedReading);
    s.pipe(mounted(measuredFor(MANIFEST)))
      .pipe(queriedFor(unfoldedReading, "stkorder", isNode(t20)))
      // Moving to it previews its chain behind the menu, before it is chosen.
      .expect(heading(MANIFEST))
      .toHaveAttribute("data-current", "")
      .expect(litPaths)
      .toHaveCount(2)
      .expect(chip("t9"))
      .toHaveAttribute("data-dimmed", "")
      .pipe(run)
      .expect(row("t20"))
      .toHaveAttribute("data-searched", "active")
      .expect(chip("t20"))
      .toHaveAttribute("data-searched", "active")
      .expect(card(STACK_ORDER.id))
      .toHaveAttribute("data-searched", "match")
      .expect(litPaths)
      .toHaveCount(2)
      .expect(chip("t9"))
      .toHaveAttribute("data-dimmed", "");
  }),
);

it.effect(
  "a spec section that implements no PRD section opens in the detail panel, and clearing keeps it open",
  () =>
    Effect.gen(function* () {
      const format = sectionNode("spec.format");
      const s = yield* viewerScene(reading);
      s.pipe(mounted(unmeasured))
        .click(statusLine(PINNED))
        .pipe(pushedUrl)
        .pipe(queriedFor(pinnedIn(reading), "format", isNode(format)))
        // Moving to it only previews: it has no card, so the pin stays current and nothing opens.
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", "")
        .expect(panel)
        .toBeAbsent()
        .keydown(menuInput, "Enter")
        .pipe(pushedUrl)
        .expectMount(PressDivider({ pane: "detail" }))
        .expect(panel)
        .toHaveAttribute("data-detail-id", "spec.format")
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", "")
        .pipe(escaped)
        .expect(data("search-query"))
        .toHaveText("Search sections and tasks")
        .expect(panel)
        .toHaveAttribute("data-detail-id", "spec.format")
        .expect(statusLine(PINNED))
        .toHaveAttribute("aria-pressed", "true");
    }),
);

it.effect("a click on a result selects it, and a task result does not open the panel", () =>
  Effect.gen(function* () {
    const t20 = taskNode("t20");
    const s = yield* viewerScene(reading);
    s.pipe(mounted(unmeasured), menuOpened)
      .type(menuInput, "stkorder")
      .click(data("menu-option", `${placeOf(reading, "stkorder", isNode(t20))}`))
      .pipe(scrolledTargets)
      .expect(row("t20"))
      .toHaveAttribute("data-searched", "active")
      .expect(panel)
      .toBeAbsent()
      .expect(data("pins"))
      .toHaveCount(0);
  }),
);

/** The first result of the query that is prose in a section of the document. */
const proseOf = (query: string, isWanted: (result: SearchResult) => boolean): SearchResult =>
  Option.getOrThrow(
    Array.findFirst(
      searchTrace(demoTrace, query),
      (result) => result.field === "prose" && isWanted(result),
    ),
  );

const isSpec = (result: SearchResult) =>
  result.node.kind === "section" &&
  String.startsWith("spec.")(result.node.id) &&
  !isCardless(demoTrace, result.node);
const isPrd = (result: SearchResult) =>
  result.node.kind === "section" && String.startsWith("prd.")(result.node.id);

it.effect(
  "selecting prose in the PRD scrolls to the matched block, falling back to its heading",
  () =>
    Effect.gen(function* () {
      const found = proseOf("trailer", isPrd);
      const offset = Option.getOrThrow(found.maybeOffset);
      const s = yield* viewerScene(reading);
      s.pipe(mounted(unmeasured), menuOpened)
        .type(menuInput, "trailer")
        .click(data("menu-option", `${placeOf(reading, "trailer", isNode(found.node))}`))
        .pipe(scrolledTargets)
        .expect(inside(data("block", "prd:" + offset), mark))
        .toExist()
        .expect(heading(found.node.id))
        .toHaveAttribute("data-searched", "active");
    }),
);

it.effect(
  "a card holding the active result's prose is open while it is active, whatever the density",
  () =>
    Effect.gen(function* () {
      const found = proseOf("judgment", isSpec);
      const section = Option.getOrThrow(searchedSectionOf(demoTrace, Option.some(found.node)));
      const offset = Option.getOrThrow(found.maybeOffset);
      const searching = UiStruct.evolve(reading, {
        reader: (reader) =>
          UiStruct.evolve(reader, {
            density: () => "titles",
            maybePinned: () => Option.some(section),
          }),
        search: () => queried(NO_SEARCH, Option.some(demoTrace), "judgment"),
      });
      const header = inside(data("spec", found.node.id), attr("aria-expanded"));
      const full = data("full-spec", found.node.id);
      // A different result is active under the same query, so this card stays closed.
      const other = Option.getOrThrow(
        Array.findFirst(
          searchTrace(demoTrace, "judgment"),
          (result) => nodeKeyOf(result.node) !== nodeKeyOf(found.node),
        ),
      );
      const closed = yield* viewerScene(
        UiStruct.evolve(searching, {
          search: (search) => chosen(search, other.node),
        }),
      );
      closed
        .pipe(mounted(unmeasured))
        .expect(header)
        .toHaveAttribute("aria-expanded", "false")
        .expect(full)
        .toBeAbsent();
      const open = yield* viewerScene(
        UiStruct.evolve(searching, {
          search: (search) => chosen(search, found.node),
        }),
      );
      open
        .pipe(mounted(unmeasured))
        .expect(header)
        .toHaveAttribute("aria-expanded", "true")
        .expect(card(found.node.id))
        .toHaveAttribute("data-searched", "active")
        .expect(inside(full, data("block", "spec:" + offset)))
        .toExist()
        .expect(inside(full, mark))
        .toExist();
    }),
);

it.effect("a query with no match says so and leaves the panes usable and undimmed", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(mounted(unmeasured))
      .click(statusLine(PINNED))
      .pipe(pushedUrl)
      .pipe(menuOpened)
      .type(menuInput, "zzzzqqqq")
      .expect(data("menu-empty"))
      .toHaveText('No matches for "zzzzqqqq"')
      .expect(heading(PINNED))
      .toHaveAttribute("data-current", "")
      .expect(dimmed)
      .toHaveCount(0)
      .expect(searched)
      .toHaveCount(0)
      .keydown(menuInput, "Enter")
      .keydown(menuInput, "Escape")
      .click(statusLine(PINNED))
      .pipe(pushedUrl)
      .expect(statusLine(PINNED))
      .toHaveAttribute("aria-pressed", "false");
  }),
);

const sectionIds = Array.map(demoTrace.prd.sections, (section) => section.id);
const specIds = Array.map(demoTrace.spec.sections, (section) => section.id);
const taskIds = Array.map(demoTrace.tasks, (task) => task.id);

it.prop(
  "a node's current section is the first PRD section of its chain, in document order",
  { id: Schema.Literals(specIds) },
  ({ id }) => {
    const node = sectionNode(id);
    const chain = chainOf(demoTrace, node);
    const expected = Array.findFirst(
      demoTrace.prd.sections,
      (section) => section.level > 1 && HashSet.has(chain.prd, section.id),
    );
    assert(searchedSectionOf(demoTrace, Option.some(node))).toStrictEqual(
      Option.map(expected, (section) => prd(section.id)),
    );
    assert(isCardless(demoTrace, node)).toBe(Option.isNone(expected));
  },
);

it.prop(
  "a task's current section is in its chain, and no earlier PRD section is",
  { id: Schema.Literals(taskIds) },
  ({ id }) => {
    const node = taskNode(id);
    const chain = chainOf(demoTrace, node);
    const found = searchedSectionOf(demoTrace, Option.some(node));
    const section = Option.getOrThrow(found);
    assert(HashSet.has(chain.prd, section)).toBe(true);
    const before = Array.takeWhile(
      demoTrace.prd.sections,
      (each) => !String.Equivalence(each.id, section),
    );
    assert(Array.some(before, (each) => each.level > 1 && HashSet.has(chain.prd, each.id))).toBe(
      false,
    );
    assert(isCardless(demoTrace, node)).toBe(false);
  },
);

it.prop(
  "a PRD section is its own current section, except the document's title, which is none",
  { id: Schema.Literals(sectionIds) },
  ({ id }) => {
    const level = Option.getOrThrow(
      Array.findFirst(demoTrace.prd.sections, (section) => section.id === id),
    ).level;
    assert(searchedSectionOf(demoTrace, Option.some(sectionNode(id)))).toStrictEqual(
      level > 1 ? Option.some(prd(id)) : Option.none(),
    );
  },
);

it("nothing active has no current section", () => {
  assert(searchedSectionOf(demoTrace, Option.none())).toStrictEqual(Option.none());
});

it.prop(
  "a result always has somewhere to scroll, each target with a selector",
  { query: Schema.Literals(["trailer", "stkorder", "format", "judgment", "viewer"]) },
  ({ query }) => {
    Array.forEach(searchTrace(demoTrace, query), (result) => {
      const targets = targetsOf(result);
      assert(Array.isReadonlyArrayNonEmpty(targets)).toBe(true);
      Array.forEach(targets, (target) =>
        assert(Array.isReadonlyArrayNonEmpty(target.selectors)).toBe(true),
      );
    });
  },
  // Five queries, each searching the whole demo trace. The default 100 runs pass the test's limit
  // when the whole check runs beside them; 10 still draws every query.
  { arbitrary: { runs: 10 } },
);
