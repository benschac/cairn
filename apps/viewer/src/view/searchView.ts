import type { Html } from "@effect/ui/html";
import { Array, String } from "effect";

import { Message } from "../message.ts";
import { MENU_TRIGGER_ID } from "../menu.ts";
import { SearchState } from "../search.ts";

const PLACEHOLDER = "Search sections and tasks";

/** The count of results, or that there are none; nothing while the query is blank. */
const statusText = (search: SearchState): string =>
  SearchState.match(search, {
    Blank: () => "",
    NoMatches: () => "No results.",
    Matches: ({ results }) =>
      Array.length(results) === 1 ? "1 result." : `${Array.length(results)} results.`,
  });

/**
 * The toolbar's search: a button that shows the current query, or says what can be searched, and
 * opens the command menu, where the query is typed. A polite count says what the search found,
 * without taking focus.
 */
export const searchView = (h: Html.H<Message>, search: SearchState) =>
  h.div
    .class("search-box")
    .attr("data-search", "")
    .children(
      h.button
        .id(MENU_TRIGGER_ID)
        .attr("type", "button")
        .class("search-trigger")
        .attr("aria-haspopup", "dialog")
        .attr("aria-label", PLACEHOLDER)
        .attr("data-search-query", "")
        .on("click", Message.ClickedMenuTrigger())
        .children(String.isEmpty(search.query) ? PLACEHOLDER : search.query),
      h.p.attr("aria-live", "polite").attr("data-search-status", "").children(statusText(search)),
    );
