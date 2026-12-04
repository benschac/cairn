import { LinesStep, NoteKind, NoteLabel, NoteStatus, Session, Sha } from "@prddd/contract";
import {
  CodeView,
  parsePatchFiles,
  type CodeViewItem,
  type CodeViewOptions,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  Array,
  Effect,
  Equal,
  Function,
  HashSet,
  MutableRef,
  Number,
  Option,
  Predicate,
  Queue,
  Record,
  Result,
  Schema,
  Stream,
  String,
} from "effect";
import { Mount } from "@effect/ui";

import {
  attributionOf,
  markLineOf,
  type Attribution,
  type HunkAttribution,
  type MarkLine,
} from "./attribution.ts";
import { Message } from "./message.ts";
import { labelText } from "./noteText.ts";
import { DiffStyle, HighlightedTurn } from "./model.ts";

/** The patch text could not be read by `@pierre/diffs`. */
export class PatchNotParsed extends Schema.TaggedError<PatchNotParsed>()("PatchNotParsed", {
  cause: Schema.Defect(),
}) {}

/** What a patch holds: the commit message `git show` leads with, and one entry per changed file. */
export interface PatchFiles {
  readonly files: ReadonlyArray<FileDiffMetadata>;
  /** The commit's header and message; none for a `git diff` patch. */
  readonly maybeMessage: Option.Option<string>;
}

/**
 * The files of a patch: `git show --patch` output for one commit. The library reads the hunks;
 * prddd only collects what it returns.
 */
export const parsePatch = (text: string): Result.Result<PatchFiles, PatchNotParsed> =>
  Result.map(
    Result.try({
      catch: (cause) => new PatchNotParsed({ cause }),
      try: () => parsePatchFiles(text),
    }),
    (patches) => ({
      files: Array.flatMap(patches, (patch) => patch.files),
      maybeMessage: Option.filter(
        Option.flatMap(Array.head(patches), (patch) => Option.fromUndefinedOr(patch.patchMetadata)),
        String.isNonEmpty,
      ),
    }),
  );

/**
 * One commit's patch as the diff mount is given it: the commit, the session its `Cairn-Session`
 * names (`null` for none), and the `git show --patch` text.
 */
export const DiffPatch = Schema.Struct({
  session: Schema.NullOr(Schema.String),
  sha: Sha,
  text: Schema.String,
});
export type DiffPatch = typeof DiffPatch.Type;

/**
 * One file of one of the diff's patches. A whole task's patches can each change a path, so a path
 * can occur several times; the newest occurrence is the one no later patch changes.
 */
export interface Occurrence {
  readonly file: FileDiffMetadata;
  /** Its item ID in the list: `itemIdOf(path)` for the newest occurrence, else `olderItemIdOf`. */
  readonly id: string;
  readonly isNewest: boolean;
  /** The commit whose patch it is in. */
  readonly sha: Sha;
  /** That commit's session, if it names one. */
  readonly session: string | null;
}

/** The ID of a file's item in the list, which a scroll names: its newest occurrence. */
export const itemIdOf = (path: string): string => `diff:${path}`;

/** The ID of an older occurrence of a file: the commit whose patch holds it, and the path. */
export const olderItemIdOf = (sha: Sha, path: string): string => `diff@${sha}:${path}`;

/**
 * Each file of each patch, in order, with its item ID, worked out in one pass from the newest: a
 * path's newest occurrence is `itemIdOf(path)`, which a selected file and a turn's hunks land on,
 * and each older one is `olderItemIdOf` of its commit.
 */
export const occurrencesOf = (
  patches: ReadonlyArray<{
    readonly files: ReadonlyArray<FileDiffMetadata>;
    readonly session: string | null;
    readonly sha: Sha;
  }>,
): ReadonlyArray<Occurrence> => {
  const flat = Array.flatMap(patches, ({ files, session, sha }) =>
    Array.map(files, (file) => ({ file, session, sha })),
  );
  const [, newestFirst] = Array.mapAccum(
    Array.reverse(flat),
    HashSet.empty<string>(),
    (seen, { file, session, sha }) => {
      const isNewest = !HashSet.has(seen, file.name);
      return [
        HashSet.add(seen, file.name),
        {
          file,
          id: isNewest ? itemIdOf(file.name) : olderItemIdOf(sha, file.name),
          isNewest,
          session,
          sha,
        },
      ];
    },
  );
  return Array.reverse(newestFirst);
};

/**
 * The files of several commits' patches, in order: each patch is parsed on its own and its files
 * follow the ones before it. A path two commits changed is in it twice. The first patch that does
 * not parse fails the whole.
 */
export const occurrencesOfPatches = (
  patches: ReadonlyArray<DiffPatch>,
): Result.Result<ReadonlyArray<Occurrence>, PatchNotParsed> =>
  Result.map(
    Result.all(
      Array.map(patches, ({ session, sha, text }) =>
        Result.map(parsePatch(text), ({ files }) => ({ files, session, sha })),
      ),
    ),
    occurrencesOf,
  );

/** The sentence the viewer shows for a patch that did not parse. */
export const describePatchNotParsed = ({ cause }: PatchNotParsed): string =>
  `The patch did not parse: ${globalThis.String(cause)}`;

/** The model's diff style reaches the mount through this attribute on its element. */
export const DIFF_STYLE_ATTRIBUTE = "data-diff-style";

/** The file the tree selected reaches the mount through this attribute on its element. */
export const FILE_ATTRIBUTE = "data-file";

/**
 * The lines a link selected in that file reach the mount through this attribute on its element,
 * written as the link writes them: `n40-42` for lines 40 to 42 of the new side, `o7` for line 7 of
 * the old side.
 */
export const LINES_ATTRIBUTE = "data-lines";

/**
 * The commit of the occurrence the lines were selected in reaches the mount through this attribute,
 * when a later commit of the diff changes the file too.
 */
export const LINES_HEAD_ATTRIBUTE = "data-lines-head";

/** The highlighted turn reaches the mount through this attribute on its element. */
export const TURN_ATTRIBUTE = "data-turn";

/** Which pane chose the highlighted turn reaches the mount through this attribute. */
export const TURN_FROM_ATTRIBUTE = "data-turn-from";

/**
 * The notes on a diff's lines reach the mount through this attribute on its element, as the JSON
 * of a list of `LineNote`s; none leaves it off.
 */
export const NOTES_ATTRIBUTE = "data-notes";

/** A note on lines of one file of the diff, as the mount draws it. */
export const LineNote = Schema.Struct({
  author: Schema.String,
  body: Schema.String,
  end: Schema.Int,
  file: Schema.String,
  id: Schema.String,
  kind: NoteKind,
  label: Schema.NullOr(NoteLabel),
  side: Schema.Literals(["new", "old"]),
  start: Schema.Int,
  status: NoteStatus,
});
export type LineNote = typeof LineNote.Type;

const LineNotes = Schema.Array(LineNote);

const LineNotesJson = Schema.fromJsonString(LineNotes);

const sameNotes = Schema.toEquivalence(LineNotes);

/** What the notes attribute holds for these notes: their JSON, and nothing for none. */
export const notesTextOf = (notes: ReadonlyArray<LineNote>): string | undefined =>
  Array.isReadonlyArrayEmpty(notes) ? undefined : Schema.encodeSync(LineNotesJson)(notes);

/** The notes in the element's attribute; none when it is missing or is not a list of them. */
export const lineNotesOf = (element: Pick<Element, "getAttribute">): ReadonlyArray<LineNote> =>
  Option.getOrElse(
    Option.flatMap(
      Option.fromNullOr(element.getAttribute(NOTES_ATTRIBUTE)),
      Schema.decodeUnknownOption(LineNotesJson),
    ),
    () => [],
  );

/** A hunk's mark as the list draws it: the turns that wrote the hunk, and whether one is highlighted. */
export interface HunkMark {
  readonly attribution: HunkAttribution;
  readonly isActive: boolean;
}

/** The notes that end on one line of a file, as the list draws them. */
export interface NoteMark {
  readonly notes: ReadonlyArray<LineNote>;
}

/** What a line annotation carries: a hunk's mark, or the notes on a line. */
export type LineMark = HunkMark | NoteMark;

const isNoteMark = (mark: LineMark): mark is NoteMark => Predicate.hasProperty(mark, "notes");

/** Draws an annotation into the list; none draws nothing. */
export type RenderMark = (annotation: { readonly metadata: LineMark }) => HTMLElement | undefined;

const NO_MARK: RenderMark = () => undefined;

/** The diff style a list starts in, and the one an attribute that is missing or unknown means. */
const DEFAULT_DIFF_STYLE: DiffStyle = "unified";

/**
 * What the list tells the mount when a person selects lines: the ID of the item the selection was
 * made in, and the range, or none when the selection was cleared.
 */
export type LinesSelected = (id: string, maybeRange: Option.Option<SelectedLineRange>) => void;

const NO_SELECTION: LinesSelected = () => undefined;

/**
 * What the list is built with. The Highlights backend colours code with the lexers and the light
 * palette the documents' fenced code uses, so Shiki is never loaded; a file's language is the one
 * `@pierre/diffs` infers from its path, and a path with no lexer is plain text with its added and
 * removed lines still marked. `setOptions` replaces the options whole, so every change to the style
 * goes through this and not through a partial.
 */
export const diffOptionsOf = (
  style: DiffStyle,
  renderMark: RenderMark = NO_MARK,
  onLines: LinesSelected = NO_SELECTION,
): CodeViewOptions<LineMark, undefined> => ({
  diffStyle: style,
  enableLineSelection: true,
  hunkSeparators: "line-info",
  lineDiffType: "word-alt",
  // A selection is reported when it is made, not as it is dragged: one message for each.
  onLineSelected: (range, context) => {
    onLines(context.item.id, Option.fromNullOr(range));
  },
  preferredHighlighter: "highlights",
  renderAnnotation: renderMark,
  stickyHeaders: true,
  theme: { dark: "pierre-dark", light: "pierre-light" },
  themeType: "system",
});

/**
 * The marks of the diff, by item ID: each occurrence whose commit is the shown session's, with the
 * session's turns traced in its own file. Another commit's occurrence is not marked, as another
 * session wrote it.
 */
export type Marks = Record.ReadonlyRecord<string, Attribution>;

export const marksOf = (occurrences: ReadonlyArray<Occurrence>, session: Session): Marks =>
  Record.fromEntries(
    Array.filterMap(occurrences, ({ file, id, session: own }) =>
      own === session.id ? Result.succeed([id, attributionOf([file], session)]) : Result.failVoid,
    ),
  );

const isWrittenBy = (hunk: HunkAttribution, id: string): boolean =>
  Array.some(hunk.turns, (turn) => turn.id === id);

/**
 * A file's marks: one line annotation per hunk, on its first changed line, active when the
 * highlighted turn wrote that hunk.
 */
export const annotationsOf = (
  file: FileDiffMetadata,
  attribution: Attribution,
  maybeTurnId: Option.Option<string>,
): ReadonlyArray<DiffLineAnnotation<HunkMark>> => {
  const hunks = Array.filter(attribution.hunks, (hunk) => hunk.path === file.name);
  return Array.getSomes(
    Array.map(file.hunks, (hunk, index) =>
      Option.map(
        Option.all({
          line: markLineOf(hunk),
          marked: Array.findFirst(hunks, (each) => each.index === index),
        }),
        ({ line, marked }) => ({
          lineNumber: line.lineNumber,
          metadata: {
            attribution: marked,
            isActive: Option.exists(maybeTurnId, (id) => isWrittenBy(marked, id)),
          },
          side: line.side,
        }),
      ),
    ),
  );
};

/**
 * A file's notes: one line annotation for each line a note ends on, on the side the note names,
 * holding every note that ends there.
 */
export const noteAnnotationsOf = (
  file: FileDiffMetadata,
  notes: ReadonlyArray<LineNote>,
): ReadonlyArray<DiffLineAnnotation<NoteMark>> =>
  Array.map(
    Record.values(
      Array.groupBy(
        Array.filter(notes, (note) => note.file === file.name),
        (note) => `${note.side}:${note.end}`,
      ),
    ),
    (group) => ({
      lineNumber: Array.headNonEmpty(group).end,
      metadata: { notes: group },
      side: Array.headNonEmpty(group).side === "new" ? "additions" : "deletions",
    }),
  );

/**
 * One `diff` item per occurrence, in the order the patches have them, with its hunks' marks when
 * `marks` has them (see `marksOf`) and, on the newest occurrence of a path, the notes on its
 * lines. A changed mark or note needs a new version for the list to draw it.
 */
export const itemsOf = (
  occurrences: ReadonlyArray<Occurrence>,
  marks: Marks = {},
  maybeTurnId: Option.Option<string> = Option.none(),
  version = 0,
  notes: ReadonlyArray<LineNote> = [],
): ReadonlyArray<CodeViewItem<LineMark>> =>
  Array.map(occurrences, ({ file, id, isNewest }) => ({
    annotations: Array.appendAll<DiffLineAnnotation<LineMark>, DiffLineAnnotation<LineMark>>(
      Option.match(Record.get(marks, id), {
        onNone: () => [],
        onSome: (attribution) => Array.copy(annotationsOf(file, attribution, maybeTurnId)),
      }),
      isNewest ? noteAnnotationsOf(file, notes) : [],
    ),
    fileDiff: file,
    id,
    type: "diff" as const,
    version,
  }));

const decodeDiffStyle = Schema.decodeUnknownOption(DiffStyle);

/** The diff style in the element's attribute; unified when it is missing or is not a style. */
export const diffStyleOf = (element: Element): DiffStyle =>
  Option.getOrElse(
    Option.flatMap(Option.fromNullOr(element.getAttribute(DIFF_STYLE_ATTRIBUTE)), decodeDiffStyle),
    () => DEFAULT_DIFF_STYLE,
  );

/** The file in the element's attribute, if the tree has selected one. */
export const fileOf = (element: Element): Option.Option<string> =>
  Option.fromNullOr(element.getAttribute(FILE_ATTRIBUTE));

const LINES_SIDES = { new: "n", old: "o" } as const;

/** What the lines attribute holds for a lines step: `n40-42`, or `n40` for one line. */
export const linesTextOf = ({ end, side, start }: typeof LinesStep.Type): string =>
  `${LINES_SIDES[side]}${start}${start === end ? "" : `-${end}`}`;

const LINES_TEXT = /^([no])(\d+)(?:-(\d+))?$/u;

const decodeLines = Schema.decodeUnknownOption(LinesStep);

/** The lines a lines attribute's text names; none when it is not a range of lines. */
export const linesFromText = (text: string): Option.Option<typeof LinesStep.Type> =>
  Option.flatMap(Option.fromNullOr(LINES_TEXT.exec(text)), (groups) =>
    Option.flatMap(
      Option.all({
        side: Option.map(Option.fromUndefinedOr(groups[1]), (letter) =>
          letter === "n" ? "new" : "old",
        ),
        start: Option.flatMap(Option.fromUndefinedOr(groups[2]), Number.parse),
      }),
      ({ side, start }) =>
        decodeLines({
          end: Option.getOrElse(
            Option.flatMap(Option.fromUndefinedOr(groups[3]), Number.parse),
            () => start,
          ),
          kind: "lines",
          side,
          start,
        }),
    ),
  );

/** The lines in the element's attribute; none when it is missing or is not a range of lines. */
export const linesOf = (element: Element): Option.Option<typeof LinesStep.Type> =>
  Option.flatMap(Option.fromNullOr(element.getAttribute(LINES_ATTRIBUTE)), linesFromText);

const decodeSha = Schema.decodeUnknownOption(Sha);

/** The commit in the element's lines head attribute, if it names one. */
export const linesHeadOf = (element: Element): Option.Option<Sha> =>
  Option.flatMap(Option.fromNullOr(element.getAttribute(LINES_HEAD_ATTRIBUTE)), decodeSha);

/** The file, the lines and their occurrence's commit, as the element's attributes name them. */
const shownLinesOf = (element: Element): ShownLines => ({
  maybeFile: fileOf(element),
  maybeHead: linesHeadOf(element),
  maybeLines: linesOf(element),
});

/**
 * The lines a selection in the list makes: the range ordered, on the side it started on. A range
 * that crosses from one side to the other has no lines on a single side, so it links its first
 * line alone.
 */
export const linesOfRange = (range: SelectedLineRange): Option.Option<typeof LinesStep.Type> => {
  const side = Option.getOrElse(
    Option.fromUndefinedOr(range.side),
    (): "additions" | "deletions" => "additions",
  );
  const isCrossing = Option.exists(Option.fromUndefinedOr(range.endSide), (end) => end !== side);
  return decodeLines({
    end: isCrossing ? range.start : Number.max(range.start, range.end),
    kind: "lines",
    side: side === "additions" ? "new" : "old",
    start: isCrossing ? range.start : Number.min(range.start, range.end),
  });
};

/**
 * The file a selection in the list was made in, the lines it selected there, and, for an older
 * occurrence of the file, the commit whose patch holds it.
 */
export interface DiffSelection {
  readonly lines: typeof LinesStep.Type;
  /** None in the newest occurrence; in an older one, its commit, up to which it is the newest. */
  readonly maybeHead: Option.Option<Sha>;
  readonly path: string;
}

/**
 * What a selection in the list selects: the file whose item it was made in, which a link names even
 * when it was not the one open, and the lines. None when it was cleared, is in no file of the patch
 * or is not lines. A selection in an older occurrence of a path also names its commit, so the link
 * it makes reopens the diff up to that commit, where the occurrence is the newest.
 */
export const diffSelectionOf = (
  occurrences: ReadonlyArray<Occurrence>,
  id: string,
  maybeRange: Option.Option<SelectedLineRange>,
): Option.Option<DiffSelection> =>
  Option.map(
    Option.all({
      lines: Option.flatMap(maybeRange, linesOfRange),
      occurrence: Array.findFirst(occurrences, (occurrence) => occurrence.id === id),
    }),
    ({ lines, occurrence }) => ({
      lines,
      maybeHead: occurrence.isNewest ? Option.none() : Option.some(occurrence.sha),
      path: occurrence.file.name,
    }),
  );

/**
 * The item a link's lines are shown in: the occurrence of `path` in the patch of `maybeHead`'s
 * commit when the list holds one, else the newest occurrence.
 */
export const linesItemIdOf = (
  list: Pick<CodeView<LineMark>, "getItem">,
  path: string,
  maybeHead: Option.Option<Sha>,
): string =>
  Option.getOrElse(
    Option.filter(
      Option.map(maybeHead, (head) => olderItemIdOf(head, path)),
      (id) => Predicate.isNotUndefined(list.getItem(id)),
    ),
    () => itemIdOf(path),
  );

const sameLines = Option.makeEquivalence(Schema.toEquivalence(LinesStep));

const sameHead = Option.makeEquivalence(Schema.toEquivalence(Sha));

const decodeHighlightedTurn = Schema.decodeUnknownOption(HighlightedTurn);

const sameTurn = Option.makeEquivalence(Schema.toEquivalence(HighlightedTurn));

/** The highlighted turn in the element's attributes, and the pane that chose it. */
export const turnOf = (element: Element): Option.Option<HighlightedTurn> =>
  Option.flatMap(Option.fromNullOr(element.getAttribute(TURN_ATTRIBUTE)), (id) =>
    decodeHighlightedTurn({ from: element.getAttribute(TURN_FROM_ATTRIBUTE), id }),
  );

/** The sentence for whatever the library threw. */
const reasonOf = (cause: unknown): string =>
  Predicate.isError(cause) ? cause.message : globalThis.String(cause);

/**
 * Scrolls the file's item, its newest occurrence, to the top of the list. A file the patch does not
 * hold scrolls nothing.
 */
const scrollToFile = (list: CodeView<LineMark>, path: string): void => {
  const id = itemIdOf(path);
  if (Predicate.isNotUndefined(list.getItem(id))) {
    list.scrollTo({ align: "start", id, type: "item" });
  }
};

/** The lines a link named, in its file, and the commit of the occurrence they were selected in. */
interface ShownLines {
  readonly maybeFile: Option.Option<string>;
  readonly maybeHead: Option.Option<Sha>;
  readonly maybeLines: Option.Option<typeof LinesStep.Type>;
}

/**
 * Selects the lines a link named in its file and scrolls to them, on the side the link names, in
 * the occurrence `linesItemIdOf` picks. No lines, or lines in a file the patch does not hold, leave
 * nothing selected.
 */
const showLines = (list: CodeView<LineMark>, shown: ShownLines): void =>
  Option.match(
    Option.filter(
      Option.map(
        Option.all({ lines: shown.maybeLines, path: shown.maybeFile }),
        ({ lines, path }) => ({
          id: linesItemIdOf(list, path, shown.maybeHead),
          lines,
        }),
      ),
      ({ id }) => Predicate.isNotUndefined(list.getItem(id)),
    ),
    {
      onNone: () => {
        list.clearSelectedLines({ notify: false });
      },
      onSome: ({ id, lines }) => {
        const side = lines.side === "new" ? "additions" : "deletions";
        list.setSelectedLines(
          { id, range: { end: lines.end, endSide: side, side, start: lines.start } },
          { notify: false },
        );
        list.scrollTo({ align: "center", id, lineNumber: lines.start, side, type: "line" });
      },
    },
  );

/** Where a turn's first hunk is: the item of the first marked occurrence it wrote, and the line. */
export const turnTargetOf = (
  occurrences: ReadonlyArray<Occurrence>,
  marks: Marks,
  turnId: string,
): Option.Option<{ readonly id: string; readonly line: MarkLine }> =>
  Array.findFirst(occurrences, ({ file, id }) =>
    Option.map(
      Option.flatMap(
        Option.flatMap(
          Option.flatMap(Record.get(marks, id), (attribution) =>
            Option.flatMap(Record.get(attribution.turns, turnId), Array.head),
          ),
          ({ index }) => Array.get(file.hunks, index),
        ),
        markLineOf,
      ),
      (line) => ({ id, line }),
    ),
  );

/** Scrolls the list to the first hunk the turn wrote. A turn that wrote none scrolls nothing. */
const scrollToTurn = (
  list: CodeView<LineMark>,
  occurrences: ReadonlyArray<Occurrence>,
  marks: Marks,
  turnId: string,
): void =>
  Option.match(turnTargetOf(occurrences, marks, turnId), {
    onNone: Function.constVoid,
    onSome: ({ id, line }) =>
      list.scrollTo({
        align: "center",
        id,
        lineNumber: line.lineNumber,
        side: line.side,
        type: "line",
      }),
  });

/**
 * A hunk's mark: a button per turn that wrote it, which sends `ClickedHunkMark`, then "Partly
 * traced" or "Not traced to a turn" where that applies. The library owns this DOM, so the mark is
 * built here and not by the view; its text goes in as text, not as markup.
 */
const markElement = (
  document: Document,
  { attribution, isActive }: HunkMark,
  onTurn: (id: string) => void,
): HTMLElement => {
  const mark = document.createElement("div");
  mark.setAttribute("data-hunk-mark", attribution.traced);
  mark.toggleAttribute("data-active", isActive);
  const buttons = Array.map(attribution.turns, (turn) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.setAttribute("data-mark-turn", turn.id);
    button.textContent = `Turn ${turn.number} · ${turn.name}`;
    button.addEventListener("click", () => onTurn(turn.id));
    return button;
  });
  const notes = Array.map(
    Array.filter(
      [
        { isShown: attribution.traced === "partly", text: "Partly traced" },
        { isShown: attribution.traced === "untraced", text: "Not traced to a turn" },
      ],
      ({ isShown }) => isShown,
    ),
    ({ text }) => {
      const note = document.createElement("span");
      note.setAttribute("data-trace-note", "");
      note.textContent = text;
      return note;
    },
  );
  Array.forEach(Array.appendAll<HTMLElement, HTMLElement>(buttons, notes), (child) => {
    mark.append(child);
  });
  return mark;
};

/** What a line note's head says: its kind, label and status, as a person reads them, and its author. */
export const lineNoteHeadOf = (note: LineNote): string =>
  `${Array.join(
    Array.appendAll(
      [note.kind],
      Array.appendAll(
        Array.map(Array.fromNullishOr(note.label), labelText),
        note.status === "resolved" ? ["resolved"] : [],
      ),
    ),
    " · ",
  )} by ${note.author}`;

/**
 * The notes on one line: a block for each, naming its kind, label, author and status over its
 * body. The library owns this DOM, so it is built here, and the text goes in as text, not as
 * markup.
 */
const notesElement = (document: Document, { notes }: NoteMark): HTMLElement => {
  const box = document.createElement("div");
  box.setAttribute("data-line-notes", "");
  Array.forEach(notes, (note) => {
    const item = document.createElement("div");
    item.setAttribute("data-line-note", note.id);
    item.setAttribute("data-note-kind", note.kind);
    item.setAttribute("data-note-status", note.status);
    const head = document.createElement("strong");
    head.textContent = lineNoteHeadOf(note);
    const body = document.createElement("p");
    body.setAttribute("data-line-note-body", "");
    body.textContent = note.body;
    item.append(head, body);
    box.append(item);
  });
  return box;
};

/** Puts a sentence where the list would be. The text goes in as text, not as markup. */
const showNote = (element: Element, note: string, isAlert: boolean): void => {
  const paragraph = element.ownerDocument.createElement("p");
  paragraph.setAttribute("role", isAlert ? "alert" : "status");
  paragraph.textContent = note;
  element.replaceChildren(paragraph);
};

/** What the list was drawn from: the patches' files and, once the session is read, their marks. */
interface Drawn {
  readonly marks: Marks;
  readonly occurrences: ReadonlyArray<Occurrence>;
  readonly renderMark: RenderMark;
}

/**
 * Scrolls the list to the first hunk of a turn the session pane chose. A turn chosen from the
 * diff's own mark leaves the list where it is, as does a list with no session.
 */
const followTurn = (
  list: CodeView<LineMark>,
  drawn: Drawn,
  maybeTurn: Option.Option<HighlightedTurn>,
): void =>
  Option.match(
    Option.filter(maybeTurn, ({ from }) => from === "session"),
    {
      onNone: Function.constVoid,
      onSome: (turn) => scrollToTurn(list, drawn.occurrences, drawn.marks, turn.id),
    },
  );

/**
 * Applies each change the model makes to the element's attributes: a new style goes to the list as
 * options, a new file is scrolled to, a new highlighted turn redraws the marks with its hunks
 * active and, when the session pane chose it, scrolls to its first hunk, and new notes redraw the
 * line annotations that hold them. The element's attributes
 * at mount are what the list started with, so only a difference from them is applied. The observer
 * disconnects when the scope closes.
 */
const watchAttributes = (
  element: Element,
  list: CodeView<LineMark>,
  drawn: Drawn,
  shown: MutableRef.MutableRef<ShownLines>,
  linesSelected: LinesSelected,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const shownStyle = MutableRef.make(diffStyleOf(element));
      const shownTurn = MutableRef.make(turnOf(element));
      const shownNotes = MutableRef.make(lineNotesOf(element));
      const version = MutableRef.make(0);
      const watcher = new MutationObserver(() => {
        const style = diffStyleOf(element);
        if (style !== MutableRef.get(shownStyle)) {
          MutableRef.set(shownStyle, style);
          list.setOptions(diffOptionsOf(style, drawn.renderMark, linesSelected));
        }
        const before = MutableRef.get(shown);
        const now = shownLinesOf(element);
        const isNewFile = !Equal.equals(now.maybeFile, before.maybeFile);
        if (isNewFile) {
          Option.match(now.maybeFile, {
            onNone: Function.constVoid,
            onSome: (path) => scrollToFile(list, path),
          });
        }
        if (
          isNewFile ||
          !sameLines(now.maybeLines, before.maybeLines) ||
          !sameHead(now.maybeHead, before.maybeHead)
        ) {
          showLines(list, now);
        }
        MutableRef.set(shown, now);
        const maybeTurn = turnOf(element);
        const notes = lineNotesOf(element);
        const isNewTurn = !sameTurn(maybeTurn, MutableRef.get(shownTurn));
        const isNewNotes = !sameNotes(notes, MutableRef.get(shownNotes));
        MutableRef.set(shownTurn, maybeTurn);
        MutableRef.set(shownNotes, notes);
        // The marks need the session; the notes do not.
        if (isNewNotes || (isNewTurn && !Record.isEmptyRecord(drawn.marks))) {
          const next = MutableRef.incrementAndGet(version);
          const turnId = Option.map(maybeTurn, ({ id }) => id);
          Array.forEach(itemsOf(drawn.occurrences, drawn.marks, turnId, next, notes), (item) => {
            list.updateItem(item);
          });
        }
        if (isNewTurn) {
          followTurn(list, drawn, maybeTurn);
        }
      });
      watcher.observe(element, {
        attributeFilter: [
          DIFF_STYLE_ATTRIBUTE,
          FILE_ATTRIBUTE,
          LINES_ATTRIBUTE,
          NOTES_ATTRIBUTE,
          LINES_HEAD_ATTRIBUTE,
          TURN_ATTRIBUTE,
          TURN_FROM_ATTRIBUTE,
        ],
        attributes: true,
      });
      return watcher;
    }),
    (watcher) => Effect.sync(() => watcher.disconnect()),
  );

/**
 * A list of the files in the element, starting in the style and at the file its attributes name,
 * with each hunk marked by the turns of the session that wrote it when there is a session. The
 * list is cleaned up when the scope closes. Anything the library throws while starting is shown in
 * the element as a sentence instead.
 */
const drawFiles = (
  element: HTMLElement,
  occurrences: ReadonlyArray<Occurrence>,
  maybeSession: Option.Option<Session>,
  onTurn: (id: string) => void,
  onLines: (maybeSelection: Option.Option<DiffSelection>) => void,
) =>
  Effect.gen(function* () {
    // The file and lines the list shows: the attributes' at mount, then each the person selected or
    // the model wrote. A selection is remembered here before it is sent, so the attributes it comes
    // back as are already shown and the list does not scroll to what the person just selected.
    const shown = MutableRef.make(shownLinesOf(element));
    const linesSelected: LinesSelected = (id, maybeRange) =>
      Option.match(diffSelectionOf(occurrences, id, maybeRange), {
        onNone: () => {
          const before = MutableRef.get(shown);
          if (Option.isSome(before.maybeLines)) {
            MutableRef.set(shown, {
              maybeFile: before.maybeFile,
              maybeHead: Option.none(),
              maybeLines: Option.none(),
            });
            onLines(Option.none());
          }
        },
        onSome: (selection) => {
          const before = MutableRef.get(shown);
          const isShown =
            sameLines(Option.some(selection.lines), before.maybeLines) &&
            sameHead(selection.maybeHead, before.maybeHead) &&
            Option.contains(before.maybeFile, selection.path);
          if (!isShown) {
            MutableRef.set(shown, {
              maybeFile: Option.some(selection.path),
              maybeHead: selection.maybeHead,
              maybeLines: Option.some(selection.lines),
            });
            onLines(Option.some(selection));
          }
        },
      });
    const drawn: Drawn = {
      marks: Option.match(maybeSession, {
        onNone: () => ({}),
        onSome: (session) => marksOf(occurrences, session),
      }),
      occurrences,
      renderMark: ({ metadata }) =>
        isNoteMark(metadata)
          ? notesElement(element.ownerDocument, metadata)
          : markElement(element.ownerDocument, metadata, onTurn),
    };
    const list = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new CodeView<LineMark>(
            diffOptionsOf(diffStyleOf(element), drawn.renderMark, linesSelected),
          ),
      ),
      (started) => Effect.sync(() => started.cleanUp()),
    );
    yield* Effect.try({
      catch: reasonOf,
      try: () => {
        list.setup(element);
        list.setItems(
          itemsOf(
            occurrences,
            drawn.marks,
            Option.map(turnOf(element), ({ id }) => id),
            0,
            lineNotesOf(element),
          ),
        );
        Option.match(fileOf(element), {
          onNone: Function.constVoid,
          onSome: (path) => scrollToFile(list, path),
        });
        // Lines a link named are selected and scrolled to after the file, so they win the scroll.
        if (Option.isSome(linesOf(element))) {
          showLines(list, shownLinesOf(element));
        }
        // A turn opened in the session pane while the diff was loading is scrolled to as well.
        followTurn(list, drawn, turnOf(element));
      },
    });
    yield* watchAttributes(element, list, drawn, shown, linesSelected);
  }).pipe(
    Effect.catch((reason) =>
      Effect.sync(() => showNote(element, `The diff could not be drawn: ${reason}`, true)),
    ),
  );

/**
 * What it sends: that it has drawn, each click on a hunk's turn, and the lines a person selects or
 * clears. Parses the patches, one commit's or each of a whole task's commits' in order, and draws
 * their files one after another into the element with the library's `CodeView`, a
 * virtualized list that owns the DOM inside the element, then watches the element's attributes
 * (see `watchAttributes`). With the shown session, each hunk of every file a commit of that
 * session changed carries a mark naming the turns that wrote it (see `marksOf`), and a click on one
 * of them is sent as `ClickedHunkMark`.
 * Cleanup calls `cleanUp()` when the element goes. Mount arguments are fixed when the element
 * appears, so the view keys the element by the patch's route path and the session: another patch,
 * or the session arriving, is another element and its own list. A patch that does not parse, or
 * has no files, says so in the element.
 */
export const RenderDiff = Mount.makeStream(
  "RenderDiff",
  {
    args: { patches: Schema.Array(DiffPatch), session: Schema.Option(Schema.toType(Session)) },
  },
  (element: Element, { patches, session }) =>
    Stream.callback<Message>((queue) =>
      Effect.gen(function* () {
        yield* Result.match(occurrencesOfPatches(patches), {
          onFailure: (error) =>
            Effect.sync(() => showNote(element, describePatchNotParsed(error), true)),
          onSuccess: (files) =>
            Array.match(files, {
              onEmpty: () =>
                Effect.sync(() => showNote(element, "This patch changes no files.", false)),
              onNonEmpty: (changed) =>
                element instanceof HTMLElement
                  ? drawFiles(
                      element,
                      changed,
                      session,
                      (id) => {
                        Queue.offerUnsafe(queue, Message.ClickedHunkMark({ id }));
                      },
                      (maybeSelection) => {
                        Queue.offerUnsafe(
                          queue,
                          Option.match(maybeSelection, {
                            onNone: () => Message.ClearedDiffLines(),
                            onSome: ({ lines: { end, side, start }, maybeHead, path }) =>
                              Message.SelectedDiffLines({ end, maybeHead, path, side, start }),
                          }),
                        );
                      },
                    )
                  : Effect.sync(() =>
                      showNote(element, "The diff has no element to draw in.", true),
                    ),
            }),
        });
        Queue.offerUnsafe(queue, Message.CompletedRenderDiff());
      }),
    ),
);
