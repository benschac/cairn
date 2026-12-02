import { UiStruct } from "@effect/ui";
import { expect as assert, it } from "@effect/vitest";
import { Array, Option, Order, Record, Schema } from "effect";

import { demoTrace } from "../src/demo.ts";
import { hostedAt } from "../src/init.ts";
import {
  GROUP_ORDER,
  MenuAction,
  activeResultOf,
  firstActiveOf,
  kindOf,
  menuResultsOf,
  previewedNodeOf,
  trunksOf,
  wrappedIndex,
  type MenuResult,
} from "../src/menu.ts";
import { Message } from "../src/message.ts";
import { Screen, type MenuPage, type Model } from "../src/model.ts";
import { NO_SEARCH, chosen, queried, searchTrace } from "../src/search.ts";
import { escapeMessage } from "../src/subscription/escape.ts";
import { menuKeys, menuShortcuts } from "../src/subscription/menuKeys.ts";
import { subscriptions } from "../src/subscription/subscription.ts";
import { update } from "../src/update.ts";
import { loaded, oneCommitTask } from "./fixtures.ts";

const titlesOf = (model: Model) => Array.map(menuResultsOf(model), (result) => result.title);

const listensToMenuKeys = (model: Model) => Array.contains(subscriptions({ model }), menuKeys);

const menuOn = (page: MenuPage, query: string, active = 0): Model =>
  UiStruct.evolve(loaded, {
    maybeMenu: () => Option.some({ active, maybeReturnFocus: Option.none(), page, query }),
  });

const kindsOf = (results: ReadonlyArray<MenuResult>) => Array.map(results, (result) => result.kind);

const nodesOf = (results: ReadonlyArray<MenuResult>, kind: MenuResult["kind"]) => {
  const ofKind: ReadonlyArray<MenuResult> = Array.filter(results, (result) => result.kind === kind);
  return Array.flatMap(ofKind, (result) =>
    MenuAction.guards.Select(result.action) ? [result.action.node] : [],
  );
};

/** Each run searches the whole demo trace, so the ten queries are drawn once, not a hundred times. */
const FEW_RUNS = { arbitrary: { runs: 10 } };

const QUERIES = Schema.Literals([
  "fuzy matchng",
  "stkorder",
  "trailer",
  "judgment",
  "viewer",
  "t5",
  "search",
  "menu",
  "card",
  "zzzzqqqq",
]);

it.prop(
  "a query's results come in the groups PRD, Spec, Tasks, then Commands, whatever it finds",
  { query: QUERIES },
  ({ query }) => {
    const ranks = Array.map(kindsOf(menuResultsOf(menuOn("root", query))), (kind) =>
      Array.findFirstIndex(GROUP_ORDER, (each) => each === kind),
    );
    const sorted = Array.sort(Array.getSomes(ranks), Order.Number);
    assert(Array.getSomes(ranks)).toStrictEqual(sorted);
  },
  FEW_RUNS,
);

it.prop(
  "the menu lists the fuzzy search's results of each kind, in the search's order",
  { query: QUERIES },
  ({ query }) => {
    const menu = menuResultsOf(menuOn("root", query));
    const searched = searchTrace(demoTrace, query);
    Array.forEach(["prd", "spec", "task"] as const, (kind) => {
      assert(nodesOf(menu, kind)).toStrictEqual(
        Array.map(
          Array.filter(searched, (result) => kindOf(result.node) === kind),
          (result) => result.node,
        ),
      );
    });
  },
  FEW_RUNS,
);

it.prop(
  "a page of its own lists only its kind, and the same results the fuzzy search finds of it",
  {
    page: Schema.Literals(["tasks", "prd", "spec"]),
    query: QUERIES,
  },
  ({ page, query }) => {
    const kind = page === "tasks" ? "task" : page;
    const results = menuResultsOf(menuOn(page, query));
    assert(Array.every(kindsOf(results), (each) => each === kind)).toBe(true);
    assert(nodesOf(results, kind)).toStrictEqual(
      Array.map(
        Array.filter(searchTrace(demoTrace, query), (result) => kindOf(result.node) === kind),
        (result) => result.node,
      ),
    );
  },
  FEW_RUNS,
);

it.prop(
  "a page lists every node of its kind before anything is typed",
  { page: Schema.Literals(["tasks", "prd", "spec"]) },
  ({ page }) => {
    const expected =
      page === "tasks"
        ? Array.length(demoTrace.tasks)
        : Array.length(page === "prd" ? demoTrace.prd.sections : demoTrace.spec.sections);
    assert(Array.length(menuResultsOf(menuOn(page, "")))).toBe(expected);
  },
);

it("a query nothing matches lists nothing on a page, and only what matches among the commands", () => {
  assert(menuResultsOf(menuOn("tasks", "zzzzqqqq"))).toStrictEqual([]);
  assert(menuResultsOf(menuOn("root", "zzzzqqqq"))).toStrictEqual([]);
});

it("a closed menu lists nothing", () => {
  assert(menuResultsOf(loaded)).toStrictEqual([]);
});

it("an empty query lists the commands, then the tasks of the current section", () => {
  const pinned = UiStruct.evolve(menuOn("root", ""), {
    reader: (reader) =>
      UiStruct.evolve(reader, { maybePinned: () => Option.some(oneCommitTaskPrd) }),
  });
  const kinds = kindsOf(menuResultsOf(pinned));
  const firstTask = Array.findFirstIndex(kinds, (kind) => kind === "task");
  assert(Option.isSome(firstTask)).toBe(true);
  const at = Option.getOrThrow(firstTask);
  assert(Array.every(Array.take(kinds, at), (kind) => kind === "command")).toBe(true);
  assert(Array.every(Array.drop(kinds, at), (kind) => kind === "task")).toBe(true);
});

const oneCommitTaskPrd = Option.getOrThrow(
  Array.head(Array.filter(oneCommitTask.prdSections, () => true)),
);

const commandTitles = (model: Model) =>
  Array.map(
    Array.filter(menuResultsOf(model), (result) => result.kind === "command"),
    (result) => result.title,
  );

it("a command that does not apply to what is in view is not listed", () => {
  const closed = commandTitles(menuOn("root", ""));
  assert(closed).not.toContain("Open the code view");
  assert(closed).not.toContain("Copy a link to what is in view");
  const withTask = UiStruct.evolve(menuOn("root", ""), {
    detail: () => [{ id: oneCommitTask.id, kind: "task" as const }],
  });
  assert(commandTitles(withTask)).toContain("Open the code view");
  assert(commandTitles(withTask)).toContain("Copy a link to what is in view");
});

it("the menu offers stack controls only while the stacks are visible", () => {
  const stacks = menuOn("root", "");
  const task = UiStruct.evolve(stacks, {
    detail: () => [{ id: oneCommitTask.id, kind: "task" as const }],
  });
  const stackCommands = ["Cards: Full spec", "Hide models and reasoning", "Unfold finished trunks"];
  assert(commandTitles(stacks)).toEqual(assert.arrayContaining(stackCommands));
  Array.forEach(["reader", "ledger"] as const, (layout) => {
    const titles = commandTitles(UiStruct.evolve(task, { layout: () => layout }));
    assert(titles).toContain("Search the PRD…");
    assert(titles).toContain("Open the code view");
    Array.forEach(stackCommands, (title) => assert(titles).not.toContain(title));
  });
});

it("a command is found by its title among the other results", () => {
  const results = menuResultsOf(menuOn("root", "search the prd"));
  assert(
    Array.some(
      results,
      (result) => result.kind === "command" && result.title === "Search the PRD…",
    ),
  ).toBe(true);
});

it.prop(
  "Down and Up wrap at the ends of the list",
  {
    active: Schema.Int.check(Schema.isBetween({ maximum: 49, minimum: 0 })),
    count: Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })),
  },
  ({ active, count }) => {
    const at = active % count;
    assert(wrappedIndex(wrappedIndex(at, 1, count), -1, count)).toBe(at);
    assert(wrappedIndex(count - 1, 1, count)).toBe(0);
    assert(wrappedIndex(0, -1, count)).toBe(count - 1);
    assert(wrappedIndex(at, 1, count) >= 0 && wrappedIndex(at, 1, count) < count).toBe(true);
  },
);

it("with nothing listed, Down and Up stay on the first", () => {
  assert(wrappedIndex(0, 1, 0)).toBe(0);
  assert(wrappedIndex(0, -1, 0)).toBe(0);
});

it.prop(
  "pressing Down once for each result comes back to the first",
  { query: QUERIES },
  ({ query }) => {
    const start = menuOn("root", query);
    const count = Array.length(menuResultsOf(start));
    const end = Array.reduce(
      Array.makeBy(count, () => 0),
      start,
      (model) => update(model, Message.PressedMenuArrowDown()).model,
    );
    assert(end).toStrictEqual(start);
  },
  FEW_RUNS,
);

it("the active result is the one the menu's index names, and none past the list's end", () => {
  const model = menuOn("root", "stkorder", 1);
  assert(Option.isSome(activeResultOf(model))).toBe(true);
  assert(Option.isNone(activeResultOf(menuOn("root", "stkorder", 99)))).toBe(true);
});

it("the active result's node is previewed behind the menu, and the search's when it has none", () => {
  const searching = UiStruct.evolve(loaded, {
    search: () => queried(NO_SEARCH, Option.some(demoTrace), "trailer"),
  });
  const other = Option.getOrThrow(
    Array.last(Array.map(searchTrace(demoTrace, "trailer"), (result) => result.node)),
  );
  const chosenModel = UiStruct.evolve(searching, {
    search: (search) => chosen(search, other),
  });
  assert(previewedNodeOf(chosenModel)).toStrictEqual(Option.some(other));
  const open = UiStruct.evolve(chosenModel, {
    maybeMenu: () =>
      Option.some({ active: 0, maybeReturnFocus: Option.none(), page: "root" as const, query: "" }),
  });
  // The first thing listed is a command, which previews nothing, so the search's stays.
  assert(previewedNodeOf(open)).toStrictEqual(Option.some(other));
  const onTask = UiStruct.evolve(open, {
    maybeMenu: () =>
      Option.some({
        active: 0,
        maybeReturnFocus: Option.none(),
        page: "tasks" as const,
        query: "",
      }),
  });
  // The first task listed is previewed in its place.
  assert(Option.exists(previewedNodeOf(onTask), (each) => each.kind === "task")).toBe(true);
});

it("Escape on the first page closes the menu and changes nothing the panes show", () => {
  const before = UiStruct.evolve(loaded, {
    detail: () => [{ id: oneCommitTask.id, kind: "task" as const }],
    reader: (reader) =>
      UiStruct.evolve(reader, { maybePinned: () => Option.some(oneCommitTaskPrd) }),
  });
  const opened = update(
    before,
    Message.PressedMenuShortcut({ maybeReturnFocus: Option.none() }),
  ).model;
  assert(Option.isSome(opened.maybeMenu)).toBe(true);
  const moved = update(
    update(opened, Message.ChangedMenuQuery({ query: "stkorder" })).model,
    Message.PressedMenuArrowDown(),
  ).model;
  assert(update(moved, Message.PressedMenuEscape()).model).toStrictEqual(before);
  assert(update(moved, Message.PressedEscape()).model).toStrictEqual(before);
});

it("Escape on a page goes back to the first page, and the menu stays open", () => {
  const onPage = menuOn("tasks", "t5");
  const back = update(onPage, Message.PressedMenuEscape()).model;
  assert(back.maybeMenu).toStrictEqual(
    Option.some({ active: 0, maybeReturnFocus: Option.none(), page: "root", query: "" }),
  );
});

it("Backspace goes back a page only when the query is empty", () => {
  const typed = menuOn("tasks", "t5");
  assert(update(typed, Message.PressedMenuBackspace()).model).toStrictEqual(typed);
  const empty = menuOn("tasks", "");
  assert(
    Option.exists(
      update(empty, Message.PressedMenuBackspace()).model.maybeMenu,
      (menu) => menu.page === "root",
    ),
  ).toBe(true);
});

it("the detail panel closes on Escape only when the menu is closed", () => {
  const withPanel = UiStruct.evolve(loaded, {
    detail: () => [{ id: oneCommitTask.id, kind: "task" as const }],
  });
  const withMenu = UiStruct.evolve(withPanel, {
    maybeMenu: () =>
      Option.some({ active: 0, maybeReturnFocus: Option.none(), page: "root" as const, query: "" }),
  });
  assert(update(withMenu, Message.PressedEscape()).model.detail).toStrictEqual(withPanel.detail);
  assert(update(withPanel, Message.PressedEscape()).model.detail).toStrictEqual([]);
});

it("a second Escape, once the menu has run a result, clears the search", () => {
  const ran = update(
    update(
      update(loaded, Message.PressedMenuShortcut({ maybeReturnFocus: Option.none() })).model,
      Message.ChangedMenuQuery({ query: "stkorder" }),
    ).model,
    Message.PressedMenuEnter(),
  ).model;
  assert(Option.isNone(ran.maybeMenu)).toBe(true);
  assert(ran.search.query).toBe("stkorder");
  assert(update(ran, Message.PressedEscape()).model.search).toStrictEqual(NO_SEARCH);
});

const press = (isMac: boolean, details: Partial<Parameters<ReturnType<typeof menuShortcuts>>[0]>) =>
  menuShortcuts(isMac)({
    alt: false,
    composing: false,
    ctrl: false,
    defaultPrevented: false,
    editable: false,
    key: "k",
    meta: false,
    repeat: false,
    selectionEnd: null,
    selectionStart: null,
    shift: false,
    ...details,
  });

it.prop(
  "K with the platform's key toggles the menu, even in a text field",
  { isMac: Schema.Boolean },
  ({ isMac }) => {
    assert(press(isMac, { editable: true, ctrl: !isMac, meta: isMac })).toBeDefined();
    // The other platform's modifier does not.
    assert(press(isMac, { ctrl: isMac, meta: !isMac })).toBeUndefined();
    assert(press(isMac, {})).toBeUndefined();
  },
);

it.prop(
  "a slash toggles the menu outside a text field only",
  { isMac: Schema.Boolean },
  ({ isMac }) => {
    assert(press(isMac, { key: "/" })).toBeDefined();
    assert(press(isMac, { editable: true, key: "/" })).toBeUndefined();
  },
);

// DEFAULT ACTIVE, HIGHLIGHTS, FOCUS, TRUNKS AND KEYS

it("a typed query makes its best title match active, wherever its group lists it", () => {
  const typed = update(
    menuOn("root", ""),
    Message.ChangedMenuQuery({ query: "fuzy matchng" }),
  ).model;
  const active = Option.getOrThrow(activeResultOf(typed));
  assert(MenuAction.guards.Select(active.action) && active.action.node.id).toBe(
    "spec.viewer.fuzzy-matching",
  );
  assert(firstActiveOf(typed)).toBeGreaterThan(0);
  assert(firstActiveOf(menuOn("root", ""))).toBe(0);
});

it("a command's title typed is the active result, ahead of prose the trace matches", () => {
  const typed = update(
    menuOn("root", ""),
    Message.ChangedMenuQuery({ query: "search the prd" }),
  ).model;
  const active = Option.getOrThrow(activeResultOf(typed));
  assert(MenuAction.guards.Run(active.action) && active.action.command).toBe("searchPrd");
});

it("on a kind's page a typed query makes the page's best title match active, not its first row", () => {
  // Each query's best match overall is of another kind, or prose, ahead of a title on the page.
  Array.forEach(["stack", "order", "layout", "comments"], (query) =>
    Array.forEach(["prd", "spec", "tasks"] as const, (page) => {
      const model = menuOn(page, query);
      const fields = Array.map(menuResultsOf(model), (result) =>
        Option.map(result.maybeMatch, (match) => match.field),
      );
      const activeField = Option.flatten(Array.get(fields, firstActiveOf(model)));
      const listsTitle = Array.some(fields, (field) => Option.contains(field, "title"));
      assert(!listsTitle || Option.contains(activeField, "title")).toBe(true);
    }),
  );
  const stack = menuOn("spec", "stack");
  assert(firstActiveOf(stack)).toBeGreaterThan(0);
});

it("a task ID typed in full is the active result, ahead of titles it loosely matches", () => {
  const typed = update(menuOn("root", ""), Message.ChangedMenuQuery({ query: "t52" })).model;
  const active = Option.getOrThrow(activeResultOf(typed));
  assert(MenuAction.guards.Select(active.action) && active.action.node.id).toBe("t52");
});

it.prop(
  "a title match is marked in the title the search matched, so its ranges fit it",
  { query: QUERIES },
  ({ query }) => {
    Array.forEach(menuResultsOf(menuOn("root", query)), (result) => {
      Option.match(result.maybeMatch, {
        onNone: () => undefined,
        onSome: (match) => {
          if (match.field === "title") {
            assert(result.title).toBe(match.text);
          }
        },
      });
    });
  },
  FEW_RUNS,
);

it("focus leaving the input of an open menu is brought back, and a closed menu is left alone", () => {
  assert(update(menuOn("root", ""), Message.BlurredMenuInput()).commands).toHaveLength(1);
  assert(update(loaded, Message.BlurredMenuInput()).commands).toBeUndefined();
});

it("folding every finished trunk, and opening each again, are commands only while they apply", () => {
  const reading = UiStruct.evolve(menuOn("root", ""), { screen: () => Screen.Reader() });
  assert(Array.isReadonlyArrayNonEmpty(trunksOf(reading))).toBe(true);
  // A trunk is folded until it is opened, so only opening applies at first.
  assert(titlesOf(reading)).toContain("Unfold finished trunks");
  assert(titlesOf(reading)).not.toContain("Fold finished trunks");
  const opened = update(reading, Message.ClickedUnfoldTrunks()).model;
  assert(Array.every(trunksOf(opened), (trunk) => !trunk.isFolded)).toBe(true);
  assert(Record.size(opened.reader.unfolded)).toBe(Array.length(trunksOf(opened)));
  assert(titlesOf(opened)).toContain("Fold finished trunks");
  assert(titlesOf(opened)).not.toContain("Unfold finished trunks");
  const folded = update(opened, Message.ClickedFoldTrunks()).model;
  assert(Array.every(trunksOf(folded), (trunk) => trunk.isFolded)).toBe(true);
});

it("an Escape that cancels an input method's composition is not the page's Escape", () => {
  const escape = { defaultPrevented: false, key: "Escape" };
  assert(escapeMessage(escape)).toEqual(Option.some(Message.PressedEscape()));
  assert(escapeMessage({ ...escape, composing: true })).toEqual(Option.none());
});

it("the menu's keys are listened to by the local viewer and not by the hosted one", () => {
  assert(listensToMenuKeys(loaded)).toBe(true);
  assert(
    listensToMenuKeys(UiStruct.evolve(loaded, { maybeHosted: () => Option.some(hostedAt()) })),
  ).toBe(false);
});
