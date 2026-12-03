import type { Html } from "@effect/ui/html";
import { Array, Option, Record, String } from "effect";

import {
  GROUP_LABELS,
  MENU_INPUT_ID,
  MENU_LISTBOX_ID,
  menuOptionId,
  menuResultsOf,
  type MenuKind,
  type MenuResult,
} from "../menu.ts";
import { Message } from "../message.ts";
import type { Menu, MenuPage, Model } from "../model.ts";
import { snippetOf, type FieldKind, type SearchResult } from "../search.ts";
import { dotView, tagView } from "../ui/marks.ts";
import { markedView } from "./nodeView.ts";

const FIELD_LABEL = {
  branch: "branch",
  id: "ID",
  prose: "text",
  title: "title",
} satisfies Record<FieldKind, string>;

/** The badge a page of its own shows before the query. */
const PAGE_BADGES = {
  prd: "PRD",
  spec: "Spec",
  tasks: "Tasks",
} satisfies Record<Exclude<MenuPage, "root">, string>;

/** What each key does in the menu's input; every other key is left to the browser. */
const KEY_MESSAGES: Record.ReadonlyRecord<string, Message> = {
  ArrowDown: Message.PressedMenuArrowDown(),
  ArrowUp: Message.PressedMenuArrowUp(),
  Enter: Message.PressedMenuEnter(),
  Escape: Message.PressedMenuEscape(),
  Tab: Message.PressedMenuTab(),
};

/**
 * The Message for a key pressed in the menu's input; a handled key is also kept from the page.
 * Backspace is handled only where it goes back a page: on a page of its own, with nothing typed.
 */
export const menuKeyMessage = (key: string, menu: Menu): Option.Option<Message> =>
  key === "Backspace"
    ? Option.liftPredicate(
        Message.PressedMenuBackspace(),
        () => menu.page !== "root" && String.isEmpty(menu.query),
      )
    : Record.get(KEY_MESSAGES, key);

/** The context of a match: a bounded stretch of the text, marked, with an ellipsis where it is cut. */
const snippetView = (h: Html.H<Message>, match: SearchResult) => {
  const snippet = snippetOf(match);
  return Array.flatten([
    snippet.isCutBefore ? ["…"] : [],
    markedView(h, snippet.text, snippet.ranges),
    snippet.isCutAfter ? ["…"] : [],
  ]);
};

/** What the query matched, and the matched text itself unless it is the title the row shows. */
const matchedFieldView = (h: Html.H<Message>, result: MenuResult) =>
  Option.match(result.maybeMatch, {
    onNone: () => null,
    onSome: (match) =>
      match.field === "title"
        ? null
        : h.span
            .attr("data-menu-field", match.field)
            .children(Array.prepend(snippetView(h, match), `${FIELD_LABEL[match.field]}: `)),
  });

const KIND_LABELS = { prd: "PRD", spec: "Spec", task: "Task" } satisfies Record<
  Exclude<MenuKind, "command">,
  string
>;

/** The marks before a title: a task's status dot and ID, a section's kind, nothing for a command. */
const leadView = (h: Html.H<Message>, result: MenuResult) => {
  const { kind } = result;
  return kind === "command"
    ? null
    : Option.match(result.maybeTask, {
        onNone: () =>
          h.span.attr("data-menu-kind", "").children(tagView(h, kind, KIND_LABELS[kind])),
        onSome: (task) =>
          h.span
            .attr("data-menu-kind", "")
            .children(dotView(h, task.status), tagView(h, "task", task.id)),
      });
};

const optionView = (h: Html.H<Message>, result: MenuResult, index: number, isActive: boolean) =>
  h.div
    .class("row")
    .id(menuOptionId(index))
    .attr("role", "option")
    .attr("aria-selected", `${isActive}`)
    .attr("data-menu-option", `${index}`)
    .attr("data-menu-kind-of", result.kind)
    .attr("data-active", isActive ? "" : undefined)
    .attr("data-current", isActive ? "" : undefined)
    .on("click", Message.ClickedMenuResult({ index }))
    .on("mouseenter", Message.HoveredMenuResult({ index }))
    .children(
      leadView(h, result),
      h.span.attr("data-menu-title", "").children(markedView(h, result.title, result.ranges)),
      matchedFieldView(h, result),
    );

const headingIdOf = (kind: MenuKind): string => `menu-group-${kind}`;

/** The results as groups: each run of one kind under its heading. */
const groupsOf = (results: ReadonlyArray<MenuResult>) =>
  Array.match(
    Array.map(results, (result, index) => ({ index, result })),
    {
      onEmpty: () => [],
      onNonEmpty: (indexed) =>
        Array.map(
          Array.groupWith(indexed, (left, right) => left.result.kind === right.result.kind),
          (group) => ({ items: group, kind: Array.headNonEmpty(group).result.kind }),
        ),
    },
  );

const groupView = (
  h: Html.H<Message>,
  group: ReturnType<typeof groupsOf>[number],
  active: number,
) =>
  h.div
    .attr("role", "group")
    .attr("aria-labelledby", headingIdOf(group.kind))
    .attr("data-menu-group", group.kind)
    .children(
      h.div.id(headingIdOf(group.kind)).class("label").children(GROUP_LABELS[group.kind]),
      Array.map(group.items, ({ index, result }) => optionView(h, result, index, index === active)),
    );

/**
 * The command menu: a modal dialog over the centre of the window, with the query at its top and
 * the results below. The query is a combobox the keys are handled in, and the results a listbox of
 * options grouped under headings, the active one named by the input. Tab stays on the input.
 */
export const menuView = (h: Html.H<Message>, model: Model, menu: Menu) => {
  const results = menuResultsOf(model);
  const hasResults = Array.isReadonlyArrayNonEmpty(results);
  const active = Array.get(results, menu.active);
  return h.div
    .class("menu")
    .attr("data-menu", "")
    .children(
      h.div.class("menu-backdrop").on("click", Message.ClickedMenuBackdrop()),
      h.div
        .class("menu-dialog")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", "Command menu")
        .children(
          h.div.class("menu-query").children(
            menu.page === "root"
              ? null
              : h.span
                  .class("tag")
                  .attr("data-menu-page", menu.page)
                  .children(PAGE_BADGES[menu.page]),
            h.input
              .id(MENU_INPUT_ID)
              .attr("type", "text")
              .attr("role", "combobox")
              .attr("aria-label", "Search commands, sections and tasks")
              .attr("placeholder", "Search sections, tasks and commands")
              .attr("autocomplete", "off")
              .attr("aria-autocomplete", "list")
              .attr("aria-expanded", `${hasResults}`)
              .attr("aria-controls", hasResults ? MENU_LISTBOX_ID : undefined)
              .attr(
                "aria-activedescendant",
                Option.getOrUndefined(Option.map(active, () => menuOptionId(menu.active))),
              )
              .value(menu.query)
              .on("input", ({ value }) => Message.ChangedMenuQuery({ query: value }))
              .on("blur", Message.BlurredMenuInput())
              // A key that works an input method is the method's, not the menu's.
              .on(
                "keydown",
                ({ composing, key }) =>
                  composing ? undefined : Option.getOrUndefined(menuKeyMessage(key, menu)),
                { preventDefault: true },
              ),
          ),
          hasResults
            ? h.div
                .id(MENU_LISTBOX_ID)
                // A new query starts the list at its top, so the first result is in view.
                .key(`${menu.page}:${menu.query}`)
                .class("menu-list")
                .attr("role", "listbox")
                .attr("aria-label", "Results")
                .children(Array.map(groupsOf(results), (group) => groupView(h, group, menu.active)))
            : String.isEmpty(String.trim(menu.query))
              ? null
              : h.p
                  .class("menu-empty")
                  .attr("role", "status")
                  .attr("data-menu-empty", "")
                  .children(`No matches for "${menu.query}"`),
        ),
    );
};
