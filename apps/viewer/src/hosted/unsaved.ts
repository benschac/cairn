import { Subscription } from "@effect/ui";
import { Context, Effect, Option, Stream } from "effect";

import type { Message } from "../message.ts";
import type { Model } from "../model.ts";
import { InPage } from "../subscription/page.ts";
import { storeDraft } from "./editor.ts";
import { Editor, draftKeptOf } from "./editorModel.ts";

/** What the page keeps as it goes: the unsaved draft and the key the browser holds it under, if there is one. */
export interface Held {
  readonly maybeKept: Option.Option<{ readonly key: string; readonly text: string }>;
}

/** The draft the Model holds now, for the listener to read when the page is asked to go. */
export const heldOf = (model: Model): Held => ({
  maybeKept: Option.flatMap(model.maybeHosted, ({ editor }) => draftKeptOf(editor)),
});

/**
 * What the page does as it is asked to go (a reload, a close, a link to another site). With a draft
 * nobody saved it asks the browser to confirm, by cancelling the event as it is dispatched, and
 * writes the draft to the browser first: the throttled write may not have run yet, and a person who
 * confirms would otherwise lose what they typed in the last second. With nothing unsaved it does
 * nothing.
 */
export const onUnload = (held: Held, event: { readonly preventDefault: () => void }): void =>
  Option.match(held.maybeKept, {
    onNone: () => undefined,
    onSome: ({ key, text }) => {
      event.preventDefault();
      Effect.runSync(storeDraft(key, text));
    },
  });

/**
 * Listens for the page going, for as long as the subscription runs. The latest draft is read when
 * the event comes, with `enter`, and never closed over. A host with no page listens to nothing.
 */
export const attachUnloadGuard = (
  context: Context.Context<never>,
  { enter }: Subscription.DirectControls<Held, Message>,
) => {
  if (!Context.get(context, InPage)) {
    return () => undefined;
  }
  const listener = (event: BeforeUnloadEvent) => enter((held) => onUnload(held, event));
  window.addEventListener("beforeunload", listener);
  return () => window.removeEventListener("beforeunload", listener);
};

/** Whether the editor is open: the only screen whose draft the page has to protect. */
export const isEditing = (model: Model): boolean =>
  Option.exists(model.maybeHosted, ({ editor }) => Editor.guards.Open(editor));

/**
 * The page's own confirmation before it goes, while the editor is open, and a no-op while no draft
 * is unsaved. Every other screen has no listener, since a page with a `beforeunload` listener cannot
 * go in some browsers' back and forward cache.
 */
export const unsavedSubscription = (model: Model) =>
  isEditing(model)
    ? Subscription.direct<Held, Message>("unsaved", undefined, heldOf(model), attachUnloadGuard)
    : Subscription.make("unsaved-idle", Stream.empty);
