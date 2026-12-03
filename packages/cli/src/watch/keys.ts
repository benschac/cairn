import { Array, Option, Predicate, String } from "effect";

import type { Key } from "./message.ts";
import type { WatchModel } from "./model.ts";
import { isKept, rowsOf } from "./rows.ts";

/** What a key does. `update` runs the action of the first binding that accepts the key. */
export type KeyAction =
  | "move"
  | "open"
  | "back"
  | "startFilter"
  | "type"
  | "erase"
  | "stopEditing"
  | "cancelEditing"
  | "cycleStatus"
  | "openInViewer"
  | "toggleHelp"
  | "quit";

/** A key that applies now, with how the bottom line names it and what it does. */
export interface KeyBinding {
  readonly accepts: (key: Key) => boolean;
  readonly action: KeyAction;
  /** What the key does, in a sentence, for the open key list. */
  readonly help: string;
  /** What the key list says it does, in a word or two. */
  readonly label: string;
  /** What the key is called on the bottom line. */
  readonly name: string;
}

export const charOf = (key: Key): Option.Option<string> =>
  Predicate.isString(key) ? Option.none() : Option.some(key.char);

const isChar =
  (...chars: ReadonlyArray<string>) =>
  (key: Key): boolean =>
    Option.exists(charOf(key), (char) => Array.contains(chars, char));

const isNamed =
  (...names: ReadonlyArray<string>) =>
  (key: Key): boolean =>
    Predicate.isString(key) && Array.contains(names, key);

/** A typed character: one that is not a control character, so a stray escape sequence is not text. */
const isText = (key: Key): boolean =>
  Option.exists(charOf(key), (char) => String.isNonEmpty(char) && !/\p{Cc}/u.test(char));

/**
 * The keys that apply to this model, in the order the bottom line lists them. It is pure, and
 * `update` handles a key only when a binding here accepts it, so a key that is not listed does nothing.
 */
export const keysFor = (model: WatchModel): ReadonlyArray<KeyBinding> => {
  const rows = Option.match(model.maybeTrace, {
    onNone: () => [],
    onSome: (trace) => rowsOf(trace, model.filter),
  });
  const isSelected = Option.exists(
    Option.all([model.maybeTrace, model.maybeSelected]),
    ([trace, key]) => isKept(trace, model.filter, key),
  );
  const { isEditing } = model.filter;
  const isTaskScreen = model.screen === "task";
  const canMove = Array.isReadonlyArrayNonEmpty(rows) || isTaskScreen;
  const quit: KeyBinding = {
    accepts: isNamed("ctrl-c"),
    action: "quit",
    help: "Quits prd watch",
    label: "quit",
    name: "Ctrl-C",
  };
  const move: ReadonlyArray<KeyBinding> = canMove
    ? [
        {
          accepts: isEditing
            ? isNamed("up", "down")
            : (key) => isNamed("up", "down")(key) || isChar("j", "k")(key),
          action: "move",
          help: "Moves the selection, or scrolls the task when it is open",
          label: isTaskScreen ? "scroll" : "move",
          name: isEditing ? "Up/Down" : "Up/Down/j/k",
        },
      ]
    : [];
  if (isEditing) {
    return Array.flatten([
      move,
      [
        {
          accepts: isText,
          action: "type",
          help: "Adds the character to the filter",
          label: "filter text",
          name: "Any key",
        },
        {
          accepts: isNamed("backspace"),
          action: "erase",
          help: "Removes the last character of the filter",
          label: "erase",
          name: "Backspace",
        },
        {
          accepts: isNamed("enter"),
          action: "stopEditing",
          help: "Stops editing and keeps the filter",
          label: "keep filter",
          name: "Enter",
        },
        {
          accepts: isNamed("escape"),
          action: "cancelEditing",
          help: "Clears the filter and stops editing",
          label: "clear filter",
          name: "Esc",
        },
        quit,
      ] satisfies ReadonlyArray<KeyBinding>,
    ]);
  }
  const isBackable = isTaskScreen || String.isNonEmpty(model.filter.text) || model.isShowingHelp;
  return Array.flatten([
    move,
    isSelected && !isTaskScreen
      ? [
          {
            accepts: isNamed("enter"),
            action: "open",
            help: "Opens the selected task full width",
            label: "open",
            name: "Enter",
          } satisfies KeyBinding,
        ]
      : [],
    isBackable
      ? [
          {
            accepts: isNamed("escape"),
            action: "back",
            help: "Goes back to the tree, or clears the filter, or closes this list",
            label: isTaskScreen
              ? "back"
              : String.isNonEmpty(model.filter.text)
                ? "clear filter"
                : "close keys",
            name: "Esc",
          } satisfies KeyBinding,
        ]
      : [],
    [
      {
        accepts: isChar("/"),
        action: "startFilter",
        help: "Starts editing the filter",
        label: "filter",
        name: "/",
      },
      {
        accepts: isChar("f"),
        action: "cycleStatus",
        help: "Shows one status at a time: all, then each status, then all",
        label: "status",
        name: "f",
      },
    ] satisfies ReadonlyArray<KeyBinding>,
    isSelected
      ? [
          {
            accepts: isChar("o"),
            action: "openInViewer",
            help: "Opens the selected task in the viewer when prd serve runs",
            label: "viewer",
            name: "o",
          } satisfies KeyBinding,
        ]
      : [],
    [
      {
        accepts: isChar("?"),
        action: "toggleHelp",
        help: "Shows or hides this list",
        label: "keys",
        name: "?",
      },
      { accepts: isChar("q"), action: "quit", help: "Quits prd watch", label: "quit", name: "q" },
      quit,
    ] satisfies ReadonlyArray<KeyBinding>,
  ]);
};
