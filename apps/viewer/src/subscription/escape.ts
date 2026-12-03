import { HtmlSubscription } from "@effect/ui/html";
import { Option } from "effect";

import { Message } from "../message.ts";

/**
 * Escape, unless something handled it first: the search input prevents the default of a key it
 * handles, so its own Escape clears the search and goes no further. An Escape that cancels an
 * input method's composition is the method's.
 */
export const escapeMessage = (event: {
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly composing?: boolean;
}): Option.Option<Message> =>
  Option.liftPredicate(
    event,
    ({ composing, defaultPrevented, key }) =>
      key === "Escape" && !defaultPrevented && composing !== true,
  ).pipe(Option.map(() => Message.PressedEscape()));

/** The page's Escape, from the document Effect UI's host listens to. */
export const escapeSubscription = HtmlSubscription.onDocument("keydown", (event) =>
  Option.getOrUndefined(escapeMessage(event)),
);
