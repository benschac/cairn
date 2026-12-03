import { UiStruct } from "@effect/ui";
import { PrdSectionId, TaskId } from "@prddd/contract";
import { it } from "@effect/vitest";
import { Array, Effect, Option } from "effect";

import { FocusMenuInput, FocusMenuReturn, ScrollMenuResult } from "../src/command.ts";
import { MENU_TRIGGER_ID, MenuAction, menuResultsOf, type CommandId } from "../src/menu.ts";
import { Message } from "../src/message.ts";
import { Screen, type Model } from "../src/model.ts";
import { IS_MAC } from "../src/subscription/menuKeys.ts";
import { ScrollSearchTargets } from "../src/update.ts";
import {
  both,
  byRole,
  data,
  detailDividerRunning,
  inside,
  loaded,
  nth,
  pushedUrl,
  readerMounted,
  resolved,
  tag,
  viewerScene,
  type ViewerSteps,
} from "./fixtures.ts";

const reading = UiStruct.evolve(loaded, { screen: () => Screen.Reader() });

const trigger = byRole("button", { name: "Search sections and tasks" });
const dialog = byRole("dialog", { name: "Command menu" });
const input = byRole("combobox", { name: "Search commands, sections and tasks" });
const listbox = byRole("listbox", { name: "Results" });
const optionAt = (index: number) => data("menu-option", `${index}`);
const heading = (id: string) => inside(data("prd-pane"), data("section", id));
const statusLine = (id: string) => data("status-line", id);
const panel = data("detail");
const searched = data("searched");
const mark = data("search-match");

const PINNED = "prd.viewer.reader";
const PRD_PINNED = PrdSectionId.make(PINNED);

const optionId = (index: number) => `menu-option-${index}`;

/** The menu's shortcut: ⌘K on macOS and Ctrl+K elsewhere, from anywhere in the page. */
const shortcut = (s: ViewerSteps) =>
  s.fireDocument("keydown", { ctrl: !IS_MAC, key: "k", meta: IS_MAC });

/** The menu took focus as it opened; the test answers for it. */
const focusedMenu = resolved(FocusMenuInput, Message.CompletedFocusMenuInput());

/** Moving the active result scrolls the list to it; the test answers for the scroll. */
const scrolledMenu = resolved(ScrollMenuResult, Message.CompletedScrollMenuResult());

/** A run result brings what it points at into view; the test answers for it. */
const scrolledTargets = (s: ViewerSteps) =>
  s.resolve(ScrollSearchTargets, Message.CompletedScrollSearchTargets());

const opened = (s: ViewerSteps) => s.pipe(shortcut, focusedMenu);

/** Typing sends the input's whole text, as the browser's input event does. */
const typed = (query: string) => (s: ViewerSteps) => s.type(input, query);
const pressed = (key: string) => (s: ViewerSteps) => s.keydown(input, key);

/** The index of the first result of the menu for `model` that does what `isWanted` says. */
const indexOfResult = (model: Model, query: string, isWanted: (action: MenuAction) => boolean) => {
  const open = UiStruct.evolve(model, {
    maybeMenu: () =>
      Option.some({ active: 0, maybeReturnFocus: Option.none(), page: "root" as const, query }),
  });
  return Option.getOrThrow(
    Array.findFirstIndex(menuResultsOf(open), (result) => isWanted(result.action)),
  );
};

const selecting = (id: string) => (action: MenuAction) =>
  MenuAction.guards.Select(action) && action.node.id === id;

const running = (command: CommandId) => (action: MenuAction) =>
  MenuAction.guards.Run(action) && action.command === command;

it.effect(
  "the shortcut opens a modal dialog whose input is a combobox over a listbox, and closes it",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted)
        .expect(dialog)
        .toBeAbsent()
        .pipe(opened)
        .expect(dialog)
        .toHaveAttribute("aria-modal", "true")
        .expect(input)
        .toHaveAttribute("aria-expanded", "true")
        .expect(input)
        .toHaveAttribute("aria-controls", "menu-results")
        .expect(input)
        .toHaveAttribute("aria-activedescendant", optionId(0))
        .expect(listbox)
        .toExist()
        .expect(optionAt(0))
        .toHaveAttribute("aria-selected", "true")
        .expect(optionAt(1))
        .toHaveAttribute("aria-selected", "false")
        // Opening again closes it.
        .pipe(shortcut)
        .expect(dialog)
        .toBeAbsent();
    }),
);

it.effect("a slash outside a text field opens it, and one typed in an input does not", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted)
      .fireDocument("keydown", { editable: true, key: "/" })
      .expectIgnored()
      .expect(dialog)
      .toBeAbsent()
      .fireDocument("keydown", { key: "/" })
      .pipe(focusedMenu)
      .expect(dialog)
      .toExist();
  }),
);

it.effect(
  "a click on the toolbar search box opens it, and closing gives focus back to the box",
  () =>
    Effect.gen(function* () {
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted)
        .click(trigger)
        .pipe(focusedMenu)
        .expect(dialog)
        .toExist()
        .pipe(pressed("Escape"))
        .pipe(resolved(FocusMenuReturn, Message.CompletedFocusMenuReturn()))
        .expect(dialog)
        .toBeAbsent()
        .expect(byRole("button", { name: "Search sections and tasks" }))
        .toHaveAttribute("id", MENU_TRIGGER_ID);
    }),
);

it.effect(
  "typing `fuzy matchng` and pressing Enter brings the Fuzzy matching section and its chain into view",
  () =>
    Effect.gen(function* () {
      const fuzzy = "spec.viewer.fuzzy-matching";
      const index = indexOfResult(reading, "fuzy matchng", selecting(fuzzy));
      const s = yield* viewerScene(reading);
      s.pipe(readerMounted, opened, typed("fuzy matchng"))
        // The best match is active as soon as the query is typed, wherever its group lists it.
        .expect(input)
        .toHaveAttribute("aria-activedescendant", optionId(index))
        .expect(optionAt(index))
        .toHaveText(/Fuzzy matching/u)
        .pipe(pressed("Enter"), scrolledTargets)
        .expect(dialog)
        .toBeAbsent()
        // The search is the menu's query, with the chosen result active and its chain previewed.
        .expect(data("search-status"))
        .toHaveText(/results\.$/u)
        .expect(data("spec", fuzzy))
        .toHaveAttribute("data-searched", "active");
    }),
);

it.effect("Search tasks…, then t52 and Enter opens t52 with its stack lit", () =>
  Effect.gen(function* () {
    const downs = indexOfResult(reading, "", running("searchTasks"));
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened);
    Array.forEach(
      Array.makeBy(downs, () => 0),
      () => {
        s.pipe(pressed("ArrowDown"), scrolledMenu);
      },
    );
    s.pipe(pressed("Enter"), focusedMenu)
      // The page's badge is shown before the query, and the query starts empty.
      .expect(data("menu-page", "tasks"))
      .toHaveText("Tasks")
      .expect(input)
      .toHaveValue("")
      .pipe(typed("t52"))
      .expect(data("menu-kind-of", "task"))
      .toExist()
      .pipe(pressed("Enter"))
      .pipe(scrolledTargets)
      .expect(dialog)
      .toBeAbsent()
      // t52 is in a finished trunk, which is folded: its stack's segment is the current one.
      .expect(both(data("segment"), data("current")))
      .toExist()
      .expect(data("search-query"))
      .toHaveText("t52");
  }),
);

it.effect("Backspace on an empty query goes back to the first page", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened)
      .pipe(typed("search tasks"))
      .pipe(pressed("Backspace"))
      .expectIgnored()
      .expect(data("menu-page"))
      .toBeAbsent();
    // From the first page, with a query typed, Backspace is the browser's.
    const page = yield* viewerScene(
      UiStruct.evolve(reading, {
        maybeMenu: () =>
          Option.some({
            active: 0,
            maybeReturnFocus: Option.none(),
            page: "tasks" as const,
            query: "",
          }),
      }),
    );
    page
      .pipe(readerMounted)
      .expect(data("menu-page", "tasks"))
      .toExist()
      .pipe(pressed("Backspace"))
      .expect(data("menu-page"))
      .toBeAbsent()
      .expect(dialog)
      .toExist();
  }),
);

it.effect("Up and Down move through the results and wrap at both ends", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    const last =
      Array.length(
        menuResultsOf(
          UiStruct.evolve(reading, {
            maybeMenu: () =>
              Option.some({
                active: 0,
                maybeReturnFocus: Option.none(),
                page: "root" as const,
                query: "",
              }),
          }),
        ),
      ) - 1;
    s.pipe(readerMounted, opened)
      .pipe(pressed("ArrowUp"))
      .expectDefaultPrevented(true)
      .pipe(scrolledMenu)
      .expect(optionAt(last))
      .toHaveAttribute("aria-selected", "true")
      .pipe(pressed("ArrowDown"))
      .pipe(scrolledMenu)
      .expect(optionAt(0))
      .toHaveAttribute("aria-selected", "true");
  }),
);

it.effect("Tab stays on the input while the dialog is open", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened).pipe(pressed("Tab")).expectDefaultPrevented(true);
  }),
);

it.effect("a query nothing matches says so, and Enter does nothing", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened, typed("zzzzqqqq"))
      .expect(data("menu-empty"))
      .toHaveText('No matches for "zzzzqqqq"')
      .expect(input)
      .toHaveAttribute("aria-expanded", "false")
      .expect(listbox)
      .toBeAbsent()
      .pipe(pressed("Enter"))
      .expect(dialog)
      .toExist();
  }),
);

it.effect(
  "Escape closes the menu with the panes, the pin and the detail panel as they were, and focus returns",
  () =>
    Effect.gen(function* () {
      const task = TaskId.make("t20");
      const withPanel = UiStruct.evolve(reading, {
        detail: () => [{ id: task, kind: "task" as const }],
      });
      const s = yield* viewerScene(withPanel);
      s.pipe(readerMounted, detailDividerRunning)
        .click(statusLine(PINNED))
        .pipe(pushedUrl)
        .click(trigger)
        .pipe(focusedMenu, typed("stkorder"))
        // The result behind the menu is previewed while it is open.
        .pipe(pressed("ArrowDown"), scrolledMenu)
        .pipe(pressed("Escape"))
        .pipe(resolved(FocusMenuReturn, Message.CompletedFocusMenuReturn()))
        .expect(dialog)
        .toBeAbsent()
        .expect(searched)
        .toHaveCount(0)
        .expect(mark)
        .toHaveCount(0)
        .expect(heading(PINNED))
        .toHaveAttribute("data-current", "")
        .expect(statusLine(PINNED))
        .toHaveAttribute("aria-pressed", "true")
        .expect(panel)
        .toHaveAttribute("data-detail-id", "t20");
    }),
);

it.effect("a second Escape, after a result has run, clears the search", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened, typed("stkorder"))
      .pipe(pressed("Enter"))
      .pipe(scrolledTargets)
      .expect(dialog)
      .toBeAbsent()
      .expect(data("spec", "spec.planning.stack-order"))
      .toHaveAttribute("data-searched", "active")
      .fireDocument("keydown", { key: "Escape" })
      .expect(searched)
      .toHaveCount(0);
  }),
);

it.effect("a command runs and closes the menu, as the control it stands for does", () =>
  Effect.gen(function* () {
    const downs = indexOfResult(reading, "", running("full"));
    // The third of the density control's buttons: Titles, Summary, Full spec.
    const fullSpec = nth(
      inside(byRole("group", { name: "How much of the spec to show" }), tag("button")),
      2,
    );
    // The density control is in the spec pane's header, which shows for a current section.
    const pinned = UiStruct.evolve(reading, {
      reader: (reader) => UiStruct.evolve(reader, { maybePinned: () => Option.some(PRD_PINNED) }),
    });
    const s = yield* viewerScene(pinned);
    s.pipe(readerMounted).expect(fullSpec).toHaveAttribute("aria-pressed", "false").pipe(opened);
    Array.forEach(
      Array.makeBy(downs, () => 0),
      () => {
        s.pipe(pressed("ArrowDown"), scrolledMenu);
      },
    );
    s.pipe(pressed("Enter"))
      .expect(dialog)
      .toBeAbsent()
      .expect(fullSpec)
      .toHaveAttribute("aria-pressed", "true");
  }),
);

it.effect("focus that leaves the input while the menu is open goes back to it", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened).blur(input).pipe(focusedMenu).expect(dialog).toExist();
  }),
);

it.effect("keys that work an input method are left to it", () =>
  Effect.gen(function* () {
    const s = yield* viewerScene(reading);
    s.pipe(readerMounted, opened)
      .keydown(input, "ArrowDown", { composing: true })
      .expectIgnored()
      .expect(input)
      .toHaveAttribute("aria-activedescendant", optionId(0))
      .keydown(input, "Enter", { composing: true })
      .expectIgnored()
      .expect(dialog)
      .toExist();
  }),
);
