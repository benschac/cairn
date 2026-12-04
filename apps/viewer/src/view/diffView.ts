import type { LinesStep, Session, Sha, TraceCommit } from "@prddd/contract";
import type { Html } from "@effect/ui/html";
import { Array, Option, Record } from "effect";

import { styleText } from "../effect-ui/attributes.ts";
import { segmentedView } from "../effect-ui/controls.ts";
import { commitPathOf } from "../codeView.ts";
import {
  DIFF_STYLE_ATTRIBUTE,
  FILE_ATTRIBUTE,
  LINES_ATTRIBUTE,
  LINES_HEAD_ATTRIBUTE,
  NOTES_ATTRIBUTE,
  linesTextOf,
  notesTextOf,
  RenderDiff,
  TURN_ATTRIBUTE,
  TURN_FROM_ATTRIBUTE,
  type DiffPatch,
  type LineNote,
} from "../diff.ts";
import type { Message } from "../message.ts";
import { PatchData, type DiffStyle, type HighlightedTurn } from "../model.ts";

/** The words on each of the diff style control's buttons, in the order they are shown. */
const DIFF_STYLE_OPTIONS: ReadonlyArray<{ readonly value: DiffStyle; readonly label: string }> = [
  { label: "Unified", value: "unified" },
  { label: "Split", value: "split" },
];

/**
 * The diff style control for the top bar: a segmented group of two buttons, one pressed. Each
 * button says for itself whether it is the style in use, so the group reads the same to a screen
 * reader as it looks.
 */
export const diffStyleToggleView = (
  h: Html.H<Message>,
  current: DiffStyle,
  onSelect: (style: DiffStyle) => Message,
) =>
  h.div.attr("data-diff-style-toggle", "").children(
    segmentedView(h, {
      label: "Diff style",
      onSelect,
      options: DIFF_STYLE_OPTIONS,
      selected: current,
    }),
  );

/** A sentence in the pane, with the room the diff itself does not need; a failure is an alert. */
const noteView = (h: Html.H<Message>, note: string, isAlert: boolean) =>
  h.p.attr("role", isAlert ? "alert" : undefined).children(note);

/**
 * What the diff marks its hunks with: the session of the commit shown, once it is read, the
 * turn a person highlighted from either pane, the lines of the selected file a link names, with
 * the commit of the older occurrence of the file they are in, if they are in one, and the notes on
 * its lines.
 */
export interface DiffMarks {
  readonly maybeLines: Option.Option<typeof LinesStep.Type>;
  readonly maybeLinesHead: Option.Option<Sha>;
  readonly notes: ReadonlyArray<LineNote>;
  readonly maybeSession: Option.Option<Session>;
  readonly maybeTurn: Option.Option<HighlightedTurn>;
}

/** A diff with no session to mark it, such as the one in the detail panel. */
export const NO_MARKS: DiffMarks = {
  maybeLines: Option.none(),
  maybeLinesHead: Option.none(),
  notes: [],
  maybeSession: Option.none(),
  maybeTurn: Option.none(),
};

/**
 * The list of loaded patches: an element with nothing in it, which the `RenderDiff` mount fills
 * with their files in order. It is keyed by the patches' route paths, and by the session once it is
 * read, so another task, commit or head, or the session arriving to mark the hunks, is a new
 * element and a new list. It scrolls on its own to fill the pane. What the model changes later (the
 * style, the selected file, the highlighted turn, the lines a link names, the notes on its lines) is
 * written to its attributes, which the mount watches.
 */
const diffListView = (
  h: Html.H<Message>,
  paths: ReadonlyArray<string>,
  patches: ReadonlyArray<DiffPatch>,
  diffStyle: DiffStyle,
  maybeFile: Option.Option<string>,
  marks: DiffMarks,
) =>
  h.div
    .key(
      Option.match(marks.maybeSession, {
        onNone: () => patchPathsText(paths),
        onSome: (session) => `${patchPathsText(paths)} ${session.id}`,
      }),
    )
    .attrs({
      "data-patch-path": patchPathsText(paths),
      [DIFF_STYLE_ATTRIBUTE]: diffStyle,
      [FILE_ATTRIBUTE]: Option.getOrUndefined(maybeFile),
      [LINES_ATTRIBUTE]: Option.getOrUndefined(Option.map(marks.maybeLines, linesTextOf)),
      [LINES_HEAD_ATTRIBUTE]: Option.getOrUndefined(
        Option.filter(marks.maybeLinesHead, () => Option.isSome(marks.maybeLines)),
      ),
      [NOTES_ATTRIBUTE]: notesTextOf(marks.notes),
      [TURN_ATTRIBUTE]: Option.getOrUndefined(Option.map(marks.maybeTurn, ({ id }) => id)),
      [TURN_FROM_ATTRIBUTE]: Option.getOrUndefined(Option.map(marks.maybeTurn, ({ from }) => from)),
      // The list scrolls inside the pane and fills it.
      style: styleText({ flex: "1", "min-height": "0", "overflow-y": "auto" }),
    })
    .onMount(RenderDiff({ patches, session: marks.maybeSession }));

/** What the diff's `data-patch-path` holds: its patches' route paths, in order, one space apart. */
export const patchPathsText = (paths: ReadonlyArray<string>): string => Array.join(paths, " ");

/**
 * The patches as they stand, as one diff: loading until every one is here, failed with the reason
 * of the first that failed, or loaded and drawn by the mount, the files of each patch after the
 * ones before, their hunks marked with the turns of `marks`' session. `commits` is the one commit
 * shown, or each of a whole task's commits oldest first.
 */
export const patchView = (
  h: Html.H<Message>,
  patches: Record.ReadonlyRecord<string, PatchData>,
  commits: ReadonlyArray<TraceCommit>,
  diffStyle: DiffStyle,
  maybeFile: Option.Option<string>,
  marks: DiffMarks = NO_MARKS,
) => {
  const paths = Array.map(commits, (commit) => commitPathOf(commit.sha));
  const note = (text: string, isAlert = false) =>
    h.div
      .attrs({
        "data-patch-path": patchPathsText(paths),
        [FILE_ATTRIBUTE]: Option.getOrUndefined(maybeFile),
      })
      .children(noteView(h, text, isAlert));
  const each = Array.map(paths, (path) =>
    Option.getOrElse(Record.get(patches, path), () => PatchData.Loading()),
  );
  return Option.match(Array.findFirst(each, PatchData.guards.Failed), {
    onNone: () =>
      Array.every(each, PatchData.guards.Loaded)
        ? diffListView(
            h,
            paths,
            Array.zipWith(commits, each, ({ session, sha }, { text }) => ({ session, sha, text })),
            diffStyle,
            maybeFile,
            marks,
          )
        : note("Loading the diff."),
    onSome: ({ message }) => note(message, true),
  });
};
