import { Command } from "@effect/ui";
import { Effect, Schema } from "effect";

import { focusElement, scrollElementIntoView } from "./dom.ts";
import { Message } from "./message.ts";
import { fetchPatch, fetchSession } from "./load.ts";
import { MENU_INPUT_ID, menuOptionId } from "./menu.ts";

/** Moves focus to the menu's input, as it opens or after a click took focus from it. */
export const FocusMenuInput = Command.make("FocusMenuInput", { args: {} }, () =>
  focusElement(`#${MENU_INPUT_ID}`).pipe(
    Effect.ignore,
    Effect.as(Message.CompletedFocusMenuInput()),
  ),
);

/** Gives focus back to the element the menu opened from, when the page still has it. */
export const FocusMenuReturn = Command.make(
  "FocusMenuReturn",
  { args: { id: Schema.String } },
  ({ id }) =>
    focusElement(`[id="${id}"]`).pipe(Effect.ignore, Effect.as(Message.CompletedFocusMenuReturn())),
);

/** Scrolls the menu's list so the active result shows; focus stays in the input. */
export const ScrollMenuResult = Command.make(
  "ScrollMenuResult",
  { args: { index: Schema.Int } },
  ({ index }) =>
    scrollElementIntoView(`#${menuOptionId(index)}`).pipe(
      Effect.ignore,
      Effect.as(Message.CompletedScrollMenuResult()),
    ),
);

/** Fetches a patch route's text and reports it, or why it could not be had. */
export const FetchPatch = Command.make(
  "FetchPatch",
  { args: { path: Schema.String } },
  ({ path }) =>
    fetchPatch(path).pipe(
      Effect.result,
      Effect.map((result) => Message.ReceivedPatch({ path, result })),
    ),
);

/** Fetches a session by ID and reports it, or why it could not be had. */
export const FetchSession = Command.make(
  "FetchSession",
  { args: { id: Schema.String } },
  ({ id }) =>
    fetchSession(id).pipe(
      Effect.result,
      Effect.map((result) => Message.ReceivedSession({ id, result })),
    ),
);
