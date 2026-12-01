import {
  LinesStep,
  PrdSectionId,
  decodeLink,
  SectionId,
  Link,
  Step,
  ownerOf as statementOwnerOf,
  type PassageStep,
  type StatementId,
  type Sha,
  type TaskId,
  type Trace,
  type TraceTask,
} from "@prddd/contract";
import { Command, UiStruct } from "@effect/ui";
import { Array, Boolean, Effect, Number, Option, Record, Result, Schema, String } from "effect";

import {
  codeScreenOf,
  filesOf,
  ownerOf,
  patchPathsOf,
  sessionCommitOf,
  shownCommitOf,
  taskOf,
} from "./codeView.ts";
import {
  FetchPatch,
  FetchSession,
  FocusMenuInput,
  FocusMenuReturn,
  ScrollMenuResult,
} from "./command.ts";
import {
  DETAIL_HEADING_ID,
  DetailNode,
  cutBackTo,
  endingOn,
  extendedBy,
  nodeShownBy,
  openedOn,
  wentBack,
} from "./detail.ts";
import {
  linkOf,
  linkTargetsOf,
  loadedOf,
  noticeOf,
  foundPassageOf,
  pathOfLink,
  resolveLink,
  sharedLengthOf,
} from "./links.ts";
import { focusElement, scrollElementIntoView, scrollElementIntoViewAfterPaint } from "./dom.ts";
import { Opened } from "./hosted/directory.ts";
import { History, Reading } from "./hosted/historyModel.ts";
import { Account, Switcher, type HostedModel } from "./hosted/model.ts";
import { HostedRoute } from "./hosted/route.ts";
import { Dialog } from "./hosted/sharing.ts";
import { hostedUpdate } from "./hosted/update.ts";
import { isDemoBuild, loadTraceOnce } from "./load.ts";
import {
  MENU_TRIGGER_ID,
  MenuAction,
  activeResultOf,
  commandMessageOf,
  firstActiveOf,
  menuResultsOf,
  previewedNodeOf,
  trunksOf,
  wrappedIndex,
  type MenuResult,
} from "./menu.ts";
import { CopyTarget, dismissCopy, finishCopy, startCopy } from "./clipboard.ts";
import { Message } from "./message.ts";
import { keptReaders, readersOf } from "./readers.ts";
import { LoadUrl, PushUrl, ReplaceUrl, linkRoute } from "./route.ts";
import {
  HighlightedTurn,
  LinkNavigation,
  LinkResource,
  PatchData,
  PresenceConnection,
  roomReaders,
  Screen,
  SessionData,
  Shown,
  WHOLE_TASK,
  loadedTraceOf,
  settledTrace,
  type CodeScreen,
  type Layout,
  type Menu,
  type Model,
  PrdReference,
} from "./model.ts";

import {
  NO_SEARCH,
  SearchState,
  resultsOf,
  chosen,
  queried,
  refreshed,
  resultOf,
} from "./search.ts";
import { Resize, deltaOf, dividerUsed, draggedTo, fittedTo, resized, stepOf } from "./panes.ts";
import type { Trail } from "./detail.ts";
import {
  ScrollTarget,
  currentOf,
  holdingSectionsOf,
  isCardless,
  isOpenCard,
  isOpenPrdSection,
  searchedSectionOf,
  targetsOf,
} from "./reader.ts";
import { neighbourOf, outlineOf } from "./reading.ts";
import { outlineEntrySelector } from "./view/outlineView.ts";
import { chainTasksOf, taskChainOf } from "./task-chain.ts";
import { Node } from "./trace.ts";
import { UrlRequest, hrefOfUrl } from "./url.ts";

// UPDATE

/**
 * What `update` makes of a Message: the next Model, and the Commands to run. `Viewer`'s `update`
 * sets the Model and runs each Command (`app.ts`).
 */
export interface Return {
  readonly commands?: ReadonlyArray<Command.Issued<Message, never, never, "Effect">>;
  readonly model: Model;
}

const nodeEquivalence = Schema.toEquivalence(DetailNode);

const sameNode = Option.makeEquivalence(nodeEquivalence);

/** The trace, once it has loaded; the code view reads tasks and commits from it. */
const traceOf = (model: Model): Option.Option<Trace> => loadedTraceOf(model.trace);

/** The task the code view is on, and what is shown of it. */
const shownIn = (model: Model) =>
  Option.flatMap(Option.liftPredicate(model.screen, Screen.guards.Code), (code) =>
    Option.map(
      Option.flatMap(traceOf(model), (trace) => taskOf(trace, code.taskId)),
      (task) => ({ code, task }),
    ),
  );

/** The model with the fetches its code view needs started. */
interface Fetches {
  readonly commands: ReadonlyArray<
    ReturnType<typeof FetchPatch.make> | ReturnType<typeof FetchSession.make>
  >;
  readonly model: Model;
}

/**
 * A patch the code view is on must be in the model. A path that is loading or loaded is left
 * alone; one that is new, or failed before, is marked loading and fetched. The demo build fetches
 * the static files its build wrote at the same paths.
 */
const patchRequested = (model: Model, path: string): Fetches =>
  Option.exists(Record.get(model.patches, path), (data) => !PatchData.guards.Failed(data))
    ? { commands: Array.empty(), model }
    : {
        commands: [FetchPatch.make({ path })],
        model: UiStruct.evolve(model, { patches: Record.set(path, PatchData.Loading()) }),
      };

/** Each of the patches requested in order, each on the model the one before it left. */
const patchesRequested = (model: Model, paths: ReadonlyArray<string>): Fetches =>
  Array.reduce(paths, { commands: Array.empty(), model }, (fetched: Fetches, path) => {
    const next = patchRequested(fetched.model, path);
    return { commands: Array.appendAll(fetched.commands, next.commands), model: next.model };
  });

/** Each patch of what the code view shows: one commit's, or each of a whole task's commits'. */
const withPatchRequested = (model: Model): Fetches =>
  patchesRequested(
    model,
    Option.match(shownIn(model), {
      onNone: () => [],
      onSome: ({ code, task }) => patchPathsOf(task, code.shown),
    }),
  );

/**
 * The session of the commit the code view shows must be in the model, as its patch must: one that
 * is loading or loaded is left alone, and one that is new, or failed before, is fetched.
 */
const sessionRequested = (model: Model, id: string): Fetches =>
  isDemoBuild() ||
  Option.exists(Record.get(model.sessions, id), (data) => !SessionData.guards.Failed(data))
    ? { commands: Array.empty(), model }
    : {
        commands: [FetchSession.make({ id })],
        model: UiStruct.evolve(model, { sessions: Record.set(id, SessionData.Loading()) }),
      };

/** The patch and the session of what the code view shows, each fetched when the model lacks it. */
const withCodeRequested = (model: Model): Fetches => {
  const patched = withPatchRequested(model);
  const sessioned = Option.match(
    Option.flatMapNullishOr(
      Option.flatMap(shownIn(patched.model), ({ code, task }) => shownCommitOf(task, code.shown)),
      (commit) => commit.session,
    ),
    {
      onNone: () => ({ commands: Array.empty(), model: patched.model }),
      onSome: (id) => sessionRequested(patched.model, id),
    },
  );
  return {
    commands: Array.appendAll(patched.commands, sessioned.commands),
    model: sessioned.model,
  };
};

/** The task the detail panel is on; none for a section or a task the trace lacks. */
const detailTaskOf = (model: Model): Option.Option<TraceTask> =>
  Option.flatMap(nodeShownBy(model.detail), (node) =>
    DetailNode.match(node, {
      draft: () => Option.none(),
      section: () => Option.none(),
      thread: () => Option.none(),
      task: ({ id }) => Option.flatMap(traceOf(model), (trace) => taskOf(trace, id)),
    }),
  );

/**
 * The routes of the whole diff of the task the detail panel is on, one per commit; none for a
 * section or a task without commits.
 */
const detailPatchPathsOf = (model: Model): ReadonlyArray<string> =>
  Option.match(detailTaskOf(model), {
    onNone: () => [],
    onSome: (task) => patchPathsOf(task, WHOLE_TASK),
  });

/** The session of the latest commit of the task the detail panel is on, when that commit has one. */
const detailSessionOf = (model: Model): Option.Option<string> =>
  Option.flatMapNullishOr(
    Option.flatMap(detailTaskOf(model), (task) => Array.last(task.commits)),
    (commit) => commit.session,
  );

/** The patches and the session the detail panel shows, each fetched when the model lacks it. */
const withDetailRequested = (model: Model): Fetches =>
  requestedAll(
    model,
    Array.appendAll(
      Array.map(
        detailPatchPathsOf(model),
        (path) => (current: Model) => patchRequested(current, path),
      ),
      Array.map(
        Array.fromOption(detailSessionOf(model)),
        (id) => (current: Model) => sessionRequested(current, id),
      ),
    ),
  );

/** The code view with what is shown of a task, when the trace has that task and commit. */
const codeOn = (model: Model, id: TaskId, maybeSha: Option.Option<Sha>): Return =>
  Option.match(
    Option.flatMap(traceOf(model), (trace) => codeScreenOf(trace, id, maybeSha)),
    {
      onNone: () => ({ model }),
      onSome: (screen) => {
        // An ask to bring a turn into view belongs to the code view it was made in, so a code view
        // opened again does not scroll to it.
        const requested = withCodeRequested(
          UiStruct.evolve(model, { maybeTurnScroll: () => Option.none(), screen: () => screen }),
        );
        return Array.isReadonlyArrayEmpty(requested.commands)
          ? { model: requested.model }
          : requested;
      },
    },
  );

/**
 * The model with this trail. When the panel is open and its last node changed, focus moves to the
 * panel's heading; a trail that shows the same node, or none, moves no focus.
 */
const detailTrailed = (model: Model, trail: Trail): Return => {
  // Another node starts with its cost block folded.
  const trailed = UiStruct.evolve(model, {
    detail: () => trail,
    isCostOpen: (isOpen) => isOpen && sameNode(nodeShownBy(trail), nodeShownBy(model.detail)),
  });
  // A task with commits shows its whole diff and its latest session, fetched unless the model has them.
  const requested = withDetailRequested(trailed);
  return {
    commands: Array.appendAll(
      Option.isSome(nodeShownBy(trail)) && !sameNode(nodeShownBy(trail), nodeShownBy(model.detail))
        ? [FocusDetailHeading.make()]
        : [],
      requested.commands,
    ),
    model: requested.model,
  };
};

// OPENING A LINK

const isPrdSection = Schema.is(PrdSectionId);

/** A search node the PRD document shows: a PRD section, not a spec section or a task. */
const isPrdNode = (node: Node): boolean => Node.guards.section(node) && isPrdSection(node.id);

/**
 * What a link holds is cleared before its steps apply: the pin, the passage, the focus, the trail,
 * the code view and its highlighted turn. A task's chain stays unless a step needs the diagram. A link opens on the reader unless a step opens code.
 */
const clearedForLink = (model: Model): Model =>
  UiStruct.evolve(model, {
    detail: () => [],
    isCostOpen: () => false,
    maybeHighlightedTurn: () => Option.none(),
    maybeTurnScroll: () => Option.none(),
    reader: (reader) =>
      UiStruct.evolve(reader, {
        maybeFocus: () => Option.none(),
        maybeLinkedStatement: () => Option.none(),
        maybePassage: () => Option.none(),
        maybePinned: () => Option.none(),
      }),
    screen: () => Screen.Reader(),
  });

/** A navigation target in the PRD must be visible before the pane can scroll to it. */
const documentRevealed = (model: Model): Model =>
  model.layout === "ledger" ? UiStruct.evolve(model, { layout: () => "reader" }) : model;

/** Pins the section or item. Pinning another one leaves the statement a link opened behind. */
const pinnedOn = (model: Model, id: PrdSectionId): Model =>
  UiStruct.evolve(model, {
    reader: (reader) =>
      UiStruct.evolve(reader, {
        maybeLinkedStatement: () => Option.none(),
        maybePinned: () => Option.some(id),
      }),
  });

/** A statement's owner is pinned and the statement is the one linked and marked, in place of a PRD passage. */
const statementLinked = (model: Model, id: StatementId): Model =>
  UiStruct.evolve(pinnedOn(model, statementOwnerOf(id)), {
    reader: (reader) =>
      UiStruct.evolve(reader, {
        maybeLinkedStatement: () => Option.some(id),
        maybePassage: Option.filter((passage) => !isPrdSection(passage.section)),
      }),
  });

const marked = (model: Model, passage: typeof PassageStep.Type): Model =>
  UiStruct.evolve(model, {
    reader: (reader) => UiStruct.evolve(reader, { maybePassage: () => Option.some(passage) }),
  });

const trailedOn = (model: Model, node: Node): Model =>
  UiStruct.evolve(model, { detail: (trail) => extendedBy(trail, node) });

/** The code view on one commit of a task, with the task at the end of the trail. */
const onCommit = (model: Model, task: TraceTask, sha: Sha): Model =>
  UiStruct.evolve(model, {
    detail: (trail) => endingOn(trail, { id: task.id, kind: "task" }),
    screen: () =>
      Screen.Code({
        maybeFile: Option.none(),
        maybeLines: Option.none(),
        maybeLinesHead: Option.none(),
        shown: Shown.OneCommit({ sha }),
        taskId: task.id,
      }),
  });

/** The code view's screen changed; with no code view open there is nothing to change. */
const inCode = (model: Model, change: (code: CodeScreen) => CodeScreen): Model =>
  Option.match(Option.liftPredicate(model.screen, Screen.guards.Code), {
    onNone: () => model,
    onSome: (code) => UiStruct.evolve(model, { screen: () => change(code) }),
  });

/**
 * A spec passage: unless the pinned section is one its section implements, the first PRD section
 * it implements is pinned; then its card opens and the passage is marked. A spec section that
 * implements no PRD section has no card, so it opens in the detail panel, as search does.
 */
const specPassageOpened = (trace: Trace, model: Model, passage: typeof PassageStep.Type): Model => {
  const id = SectionId.make(passage.section);
  const implemented = Option.match(
    Array.findFirst(trace.spec.sections, (section) => section.id === id),
    { onNone: () => [], onSome: (section) => section.keys.implements },
  );
  return Array.match(implemented, {
    onEmpty: () => trailedOn(marked(model, passage), { id, kind: "section" }),
    // The card is in the stacks' spec pane, so the link opens there.
    onNonEmpty: (prds) =>
      UiStruct.evolve(marked(model, passage), {
        layout: () => "stacks",
        reader: (reader) =>
          UiStruct.evolve(reader, {
            maybeLinkedStatement: (maybeLinked) =>
              Option.exists(reader.maybePinned, (pinned) => Array.contains(prds, pinned))
                ? maybeLinked
                : Option.none(),
            maybePinned: (maybePinned) =>
              Option.exists(maybePinned, (pinned) => Array.contains(prds, pinned))
                ? maybePinned
                : Option.some(Array.headNonEmpty(prds)),
            opened: Record.set(id, true),
          }),
      }),
  });
};

/** A turn is highlighted as `ClickedTurn` opening it does, and the session pane scrolls to it. */
const turnHighlighted = (model: Model, id: string): Model =>
  UiStruct.evolve(model, {
    maybeHighlightedTurn: () => Option.some(HighlightedTurn.make({ from: "session", id })),
    maybeTurnScroll: () => Option.some(id),
    openedTurns: Record.set(id, true),
    turnScrollRequest: Number.increment,
  });

/** Applies one step of a link the way the click it stands for does. */
const appliedStep = (trace: Trace, model: Model, step: Step): Model =>
  Step.match(step, {
    commit: ({ sha }) =>
      Option.match(ownerOf(trace, sha), {
        onNone: () => model,
        onSome: (task) => onCommit(model, task, sha),
      }),
    // A diff follows its task's step, so the trail ends on that task.
    diff: ({ head }) =>
      Option.match(Option.filter(nodeShownBy(model.detail), DetailNode.guards.task), {
        onNone: () => model,
        onSome: ({ id }) =>
          UiStruct.evolve(model, {
            screen: () =>
              Screen.Code({
                maybeFile: Option.none(),
                maybeLines: Option.none(),
                maybeLinesHead: Option.none(),
                shown: Shown.WholeTask({ maybeHead: Option.some(head) }),
                taskId: id,
              }),
          }),
      }),
    file: ({ path }) =>
      inCode(model, (code) =>
        UiStruct.evolve(code, {
          maybeFile: () => Option.some(path),
          maybeLines: () => Option.none(),
          maybeLinesHead: () => Option.none(),
        }),
      ),
    lines: (lines) =>
      inCode(model, (code) =>
        UiStruct.evolve(code, {
          maybeLines: () => Option.some(lines),
          maybeLinesHead: () => Option.none(),
        }),
      ),
    note: () => model,
    statement: ({ id }) => statementLinked(documentRevealed(model), id),
    passage: (passage) =>
      isPrdSection(passage.section)
        ? marked(
            pinnedOn(shownInPrd(documentRevealed(model), passage.section), passage.section),
            passage,
          )
        : specPassageOpened(trace, model, passage),
    section: ({ id }) =>
      isPrdSection(id)
        ? pinnedOn(shownInPrd(documentRevealed(model), id), id)
        : trailedOn(model, { id: SectionId.make(id), kind: "section" }),
    // A stack or segment is a box in the diagram, which a chain replaces.
    segment: (focus) =>
      UiStruct.evolve(withoutChain(model), {
        layout: () => "stacks",
        reader: (reader) => UiStruct.evolve(reader, { maybeFocus: () => Option.some(focus) }),
      }),
    stack: (focus) =>
      UiStruct.evolve(withoutChain(model), {
        layout: () => "stacks",
        reader: (reader) => UiStruct.evolve(reader, { maybeFocus: () => Option.some(focus) }),
      }),
    task: ({ id }) => trailedOn(showingTask(trace, model, id), { id, kind: "task" }),
    // With no code step before it, a turn opens the code view on its session's newest commit. A
    // code step whose commit is another session's counts as none: its session pane cannot show it.
    turn: ({ session, turn }) =>
      turnHighlighted(
        Option.exists(
          Option.flatMap(Option.liftPredicate(model.screen, Screen.guards.Code), (code) =>
            Option.flatMap(taskOf(trace, code.taskId), (task) => shownCommitOf(task, code.shown)),
          ),
          (commit) => commit.session === session,
        )
          ? model
          : Option.match(sessionCommitOf(trace, session), {
              onNone: () => model,
              onSome: ({ commit, task }) => onCommit(model, task, commit.sha),
            }),
        turn,
      ),
  });

/** The fetches started one after another, each on the model the one before it left. */
const requestedAll = (
  model: Model,
  requests: ReadonlyArray<(current: Model) => Fetches>,
): Fetches =>
  Array.reduce(requests, { commands: Array.empty(), model }, (fetched, request) => {
    const next = request(fetched.model);
    return { commands: Array.appendAll(fetched.commands, next.commands), model: next.model };
  });

/**
 * The patches and sessions an opened link shows, fetched through the code view's and the detail
 * panel's requests when the model has never asked for them. One that failed is not asked for
 * again here: the notice says why, and selecting it again retries.
 */
const linkRequested = (
  model: Model,
  steps: ReadonlyArray<Step>,
  waitedPaths: ReadonlyArray<string>,
): Fetches => {
  const shown = shownIn(model);
  const paths = Array.dedupe(
    Array.appendAll(
      Array.appendAll(
        Option.match(shown, {
          onNone: () => [],
          onSome: ({ code, task }) => patchPathsOf(task, code.shown),
        }),
        detailPatchPathsOf(model),
      ),
      waitedPaths,
    ),
  );
  const sessions = Array.dedupe(
    Array.appendAll(
      Array.getSomes([
        Option.flatMapNullishOr(
          Option.flatMap(shown, ({ code, task }) => shownCommitOf(task, code.shown)),
          (commit) => commit.session,
        ),
        detailSessionOf(model),
      ]),
      Array.filterMap(steps, (step) =>
        Step.guards.turn(step) ? Result.succeed(step.session) : Result.failVoid,
      ),
    ),
  );
  return requestedAll(
    model,
    Array.appendAll(
      Array.map(
        Array.filter(paths, (path) => !Record.has(model.patches, path)),
        (path) => (current: Model) => patchRequested(current, path),
      ),
      Array.map(
        Array.filter(sessions, (id) => !Record.has(model.sessions, id)),
        (id) => (current: Model) => sessionRequested(current, id),
      ),
    ),
  );
};

/**
 * Opens a link. It is resolved against the trace and the data the model has, what a link holds is
 * cleared, and each step that resolves is applied the way its click is. A step still waiting for
 * its patch or session is applied too, with the steps after it, and the link stays pending until
 * the data arrives and it is resolved again; a step that is missing then is left out. The notice
 * says what did not open. The commands fetch what the steps show and bring into view each step
 * past the ones the old link and the new one share. Before the first trace the link only waits.
 */
export const openLink = (model: Model, link: Link): Return =>
  openedFrom(model, link, Option.none());

/**
 * Opens a link, and also brings into view its steps from index `maybeArrivedFrom` on that now
 * resolve: the ones that were waiting for data that has arrived. They were counted as open before
 * their elements were in the page, so the old link and the new one share them.
 */
/** Whether two asks to bring a turn into view name the same turn, or are both absent. */
const sameTurnScroll = Option.makeEquivalence(String.Equivalence);

const openedFrom = (model: Model, link: Link, maybeArrivedFrom: Option.Option<number>): Return =>
  Option.match(traceOf(model), {
    onNone: () => ({
      model: UiStruct.evolve(model, { navigation: () => LinkNavigation.AwaitingTrace({ link }) }),
    }),
    onSome: (trace) => {
      const resolution = resolveLink(trace, link, loadedOf(model));
      const steps: ReadonlyArray<Step> = Array.appendAll(
        Array.map(resolution.resolved, ({ step }) => step),
        Option.match(resolution.waiting, {
          onNone: () => [],
          onSome: ({ index }) => Array.drop(link, index),
        }),
      );
      const walked: Model = Array.reduce(steps, clearedForLink(model), (current: Model, step) =>
        appliedStep(trace, current, step),
      );
      // A link resolved again as its data arrives keeps its ask to bring a turn into view. The turn
      // list waits for its turn, so a new ask would only scroll back a pane the reader has moved.
      const asked: Model =
        Option.isSome(maybeArrivedFrom) &&
        sameTurnScroll(walked.maybeTurnScroll, model.maybeTurnScroll)
          ? UiStruct.evolve(walked, { turnScrollRequest: () => model.turnScrollRequest })
          : walked;
      const applied = UiStruct.evolve(asked, {
        maybeLinkNotice: () => noticeOf(Result.succeed(resolution)),
        navigation: () =>
          Option.match(resolution.waiting, {
            onNone: () => LinkNavigation.Idle(),
            onSome: (step) => LinkNavigation.AwaitingStep({ link, step }),
          }),
      });
      const requested = linkRequested(
        applied,
        steps,
        Array.fromOption(
          Option.flatMap(resolution.waiting, ({ resource }) =>
            LinkResource.guards.Patch(resource) ? Option.some(resource.path) : Option.none(),
          ),
        ),
      );
      const before = linkOf(model);
      const after = linkOf(requested.model);
      const arrived: ReadonlyArray<Step> = Option.match(maybeArrivedFrom, {
        onNone: () => [],
        onSome: (from) =>
          Array.filterMap(resolution.resolved, ({ index, step }) =>
            index >= from ? Result.succeed(step) : Result.failVoid,
          ),
      });
      const opened: ReadonlyArray<Step> = Array.appendAll(
        Array.drop(after, sharedLengthOf(before, after)),
        arrived,
      );
      const targets = Array.flatMap(opened, (step) => linkTargetsOf(trace, step));
      return {
        commands: Array.appendAll(
          requested.commands,
          Array.isReadonlyArrayNonEmpty(targets) ? [ScrollLinkTargets.make({ targets })] : [],
        ),
        model: requested.model,
      };
    },
  });

/**
 * Opens the selected passage of `section` as a step, pinning and marking it as a link does, and
 * copies the link up to that step. What else is open stays where it is, and nothing scrolls: the
 * passage is already in front of the reader. Without a trace, with no selection in that section or
 * with one its prose does not hold, nothing happens.
 */
const passageLinkCopied = (model: Model, section: SectionId): Return =>
  Option.match(
    Option.flatMap(traceOf(model), (trace) =>
      Option.map(
        Option.flatMap(
          Option.filter(model.maybeSelectedPassage, (selection) => selection.section === section),
          (selection) => foundPassageOf(trace, selection),
        ),
        (passage) => ({ passage, trace }),
      ),
    ),
    {
      onNone: () => ({ model }),
      onSome: ({ passage, trace }) => {
        const opened = appliedStep(trace, model, passage);
        const link = linkOf(opened);
        const upToPassage = Option.match(
          Array.findFirstIndex(link, (step) => step.kind === "passage"),
          { onNone: () => link, onSome: (index) => Array.take(link, index + 1) },
        );
        return copyLink(opened, pathOfLink(upToPassage));
      },
    },
  );

const decodeLines = Schema.decodeUnknownOption(LinesStep);

/**
 * The lines a person selected in the diff, in the file they selected them in, which becomes the
 * code view's file: the link then names the file and the lines together, whether or not the file
 * was picked in the tree. Lines selected in an older occurrence of the file keep its commit, which
 * the link names as the diff's head. A range that is not lines leaves the file with none. With no
 * code view open there is nothing to set.
 */
const linesSelected = (
  model: Model,
  path: string,
  maybeLines: Option.Option<typeof LinesStep.Type>,
  maybeHead: Option.Option<Sha>,
): Model =>
  inCode(model, (code) =>
    UiStruct.evolve(code, {
      maybeFile: () => Option.some(path),
      maybeLines: () => maybeLines,
      maybeLinesHead: () => Option.filter(maybeHead, () => Option.isSome(maybeLines)),
    }),
  );

/** The diff's selection was cleared: the file stays and its lines go. */
const linesCleared = (model: Model): Model =>
  inCode(model, (code) =>
    UiStruct.evolve(code, {
      maybeLines: () => Option.none(),
      maybeLinesHead: () => Option.none(),
    }),
  );

const sameResource = Schema.toEquivalence(LinkResource);

/** Only the response for the blocked step resumes navigation, starting at that step. */
const reopened = (received: Model, resource: LinkResource): Return => {
  const navigation = received.navigation;
  return LinkNavigation.guards.AwaitingStep(navigation) &&
    sameResource(navigation.step.resource, resource)
    ? openedFrom(received, navigation.link, Option.some(navigation.step.index))
    : { model: received };
};

/** The messages that bring a pending link its data, which reopen it rather than cancel it. */
const isLinkData = Schema.is(
  Schema.Union([
    Message.cases.ReceivedPatch,
    Message.cases.ReceivedSession,
    Message.cases.SettledLoadTrace,
  ]),
);

/** Whether two screens are the same one of the reader and the code view. */
const isSameScreen = (self: Screen, that: Screen): boolean =>
  Screen.guards.Code(self) === Screen.guards.Code(that);

const sameNavigation = Schema.toEquivalence(LinkNavigation);

const linkEquivalence = Schema.toEquivalence(Link);

/**
 * A person who moves on while a link waits for its data cancels it: once the screen, the trail, the
 * pin, the passage, the focus, the file, the lines or the turn changed, a late patch or session only
 * fills its cache and never reapplies the link over the newer choice.
 */
const pendingCancelled = (model: Model, message: Message, result: Return): Return =>
  !LinkNavigation.guards.Idle(result.model.navigation) &&
  !isLinkData(message) &&
  sameNavigation(model.navigation, result.model.navigation) &&
  (!isSameScreen(model.screen, result.model.screen) ||
    !linkEquivalence(linkOf(model), linkOf(result.model)))
    ? UiStruct.evolve(result, {
        model: (current) => UiStruct.evolve(current, { navigation: () => LinkNavigation.Idle() }),
      })
    : result;

/** The resize this pointer is making; none while nothing is resized or another pointer resizes. */
const resizeByPointer = (resize: Resize, pointerId: number) =>
  Option.filter(
    Option.liftPredicate(resize, Resize.guards.Resizing),
    (resizing) => resizing.pointerId === pointerId,
  );

/**
 * A result chosen in the menu becomes active, which makes its first PRD section current.
 * A spec section or task without a visible pane to scroll to opens in the detail panel.
 */
const selectedInReader = (model: Model, node: Node): Return => {
  const chosenModel = UiStruct.evolve(model, {
    search: (search) => chosen(search, node),
  });
  // A task the chain does not show is in the diagram, which comes back to show it.
  const selected = Option.match(
    Option.all({ task: Option.filter(Option.some(node), Node.guards.task), trace: traceOf(model) }),
    {
      onNone: () => chosenModel,
      onSome: ({ task, trace }) => showingTask(trace, chosenModel, task.id),
    },
  );
  return Option.match(
    Option.all({ result: resultOf(resultsOf(selected.search), node), trace: traceOf(model) }),
    {
      onNone: () => ({ model: selected }),
      onSome: ({ result, trace }) => {
        // Outside the stacks, tasks and spec sections have no pane to scroll to.
        const opensDetail = model.layout !== "stacks" && !isPrdNode(node);
        if (opensDetail || isCardless(trace, node)) {
          const detail = UiStruct.evolve(selected, {
            detail: () => openedOn(node),
            isCostOpen: () => false,
          });
          return opensDetail ? withDetailRequested(detail) : { model: detail };
        }
        return {
          commands: [ScrollSearchTargets.make({ targets: targetsOf(result) })],
          model: documentRevealed(selected),
        };
      },
    },
  );
};

/** A result chosen in the menu: it is active; only the reader has results to scroll to. */
const selectedResult = (model: Model, node: Node): Return =>
  Screen.guards.Reader(model.screen)
    ? selectedInReader(model, node)
    : { model: UiStruct.evolve(model, { search: (search) => chosen(search, node) }) };

/** A pinned section is unpinned by a second click on its status line; any other becomes the pin. */
const pinToggled = (maybePinned: Option.Option<PrdSectionId>, id: PrdSectionId) =>
  Option.contains(maybePinned, id) ? Option.none() : Option.some(id);

/** The stacks pane shows every stack again, and the chain's runs are forgotten. */
const withoutChain = (model: Model): Model =>
  UiStruct.evolve(model, {
    reader: (reader) =>
      UiStruct.evolve(reader, { chainOpened: () => ({}), maybeChained: () => Option.none() }),
  });

/**
 * The chain kept when it shows `id`, and cleared otherwise, so that the stacks pane draws the task
 * a search result or a link step brings into view. A chain whose focus is gone is cleared too.
 */
const showingTask = (trace: Trace, model: Model, id: TaskId): Model =>
  Option.match(model.reader.maybeChained, {
    onNone: () => model,
    onSome: (focus) =>
      Option.exists(taskChainOf(trace, focus, model.reader.chainOpened), (chain) =>
        Array.contains(chainTasksOf(chain), id),
      )
        ? model
        : withoutChain(model),
  });

/** The chain cleared when the trace no longer holds its focus, so Escape acts on what is shown. */
const chainReconciled = (model: Model): Model =>
  Option.exists(
    Option.all({ focus: model.reader.maybeChained, trace: traceOf(model) }),
    ({ focus, trace }) => Option.isNone(taskChainOf(trace, focus, {})),
  )
    ? withoutChain(model)
    : model;

/** Nothing is marked by a spec card's chip any more. */
const unmarked = (model: Model): Model =>
  UiStruct.evolve(model, {
    reader: (reader) => UiStruct.evolve(reader, { maybeMarked: () => Option.none() }),
  });

/**
 * A PRD section's status line or an item's annotation: the pin moves to it, or goes when it was the
 * pin. Pinning keeps the pane where it is. A PRD passage a link opened belongs to the pin it
 * replaces, so it goes with it.
 */
const pinClicked = (model: Model, id: PrdSectionId): Return => ({
  model: UiStruct.evolve(unmarked(model), {
    clipboard: dismissCopy,
    reader: (reader) =>
      UiStruct.evolve(reader, {
        maybeLinkedStatement: () => Option.none(),
        maybePassage: Option.filter((passage) => !isPrdSection(passage.section)),
        maybePinned: (maybePinned) => pinToggled(maybePinned, id),
      }),
  }),
});

/** The model with the section holding the item opened, so the item is in the PRD pane. A heading is already. */
const shownInPrd = (model: Model, id: PrdReference): Model =>
  UiStruct.evolve(model, {
    reader: (reader) =>
      UiStruct.evolve(reader, {
        prdOpened: (opened) =>
          Option.match(
            Option.flatMap(traceOf(model), (trace) =>
              Array.findFirst(trace.prd.items, (item) => String.Equivalence(item.id, id)),
            ),
            { onNone: () => opened, onSome: (item) => Record.set(opened, item.section, true) },
          ),
      }),
  });

/**
 * A spec card's chip: the PRD pane scrolls to the section or item it names and it is marked. An
 * item inside a folded section opens that section first, so there is something to scroll to.
 */
const chipClicked = (model: Model, id: PrdReference): Return => ({
  commands: [ScrollPrdSection.make({ id })],
  model: UiStruct.evolve(shownInPrd(documentRevealed(model), id), {
    reader: (reader) => UiStruct.evolve(reader, { maybeMarked: () => Option.some(id) }),
  }),
});

/**
 * The section the reader was reading, scrolled back to the top of a PRD pane drawn again: the one
 * at the top, else the pinned one; the pin stays as it was. None before the pane was measured.
 */
const readingPlaceKept = (model: Model) =>
  Array.map(
    Option.toArray(Option.orElse(model.reader.maybeAtTop, () => model.reader.maybePinned)),
    (id) => ScrollPrdSection.make({ id }),
  );

/**
 * The plan screen laid out another way. The reader and the ledger share one PRD pane, which keeps
 * its scroll; going to or from the stacks draws the pane again, so it is scrolled back to the
 * section being read.
 */
const layoutChosen = (model: Model, layout: Layout): Return =>
  layout === model.layout
    ? { model }
    : {
        commands:
          (layout === "stacks") === (model.layout === "stacks") ? [] : readingPlaceKept(model),
        model: UiStruct.evolve(model, { layout: () => layout }),
      };

/**
 * A section chosen in the outline becomes the current section at once, unpinned, and the PRD
 * scrolls to it; a folded section opens first, so there is something to scroll to. A search's
 * preview ends, so it no longer stands in for the section chosen.
 */
const outlineSectionChosen = (model: Model, id: PrdSectionId): Return => ({
  commands: [ScrollPrdSection.make({ id })],
  model: UiStruct.evolve(shownInPrd(unmarked(model), id), {
    search: () => NO_SEARCH,
    reader: (reader) =>
      UiStruct.evolve(reader, {
        maybeAtTop: () => Option.some(id),
        maybeLinkedStatement: () => Option.none(),
        maybePassage: Option.filter((passage) => !isPrdSection(passage.section)),
        maybePinned: () => Option.none(),
      }),
  }),
});

/** No buttons held: the pointer is up, whether or not its release was heard. */
const NO_BUTTONS = 0;

/**
 * The next Model and Commands for a Message. The hosted build has its own screens and answers its
 * own Messages (`hosted/update.ts`); the demo and `prd serve` have the reader.
 */
export const update = (model: Model, message: Message): Return =>
  Option.match(model.maybeHosted, {
    onNone: () => pendingCancelled(model, message, updated(model, message)),
    onSome: (hosted) =>
      isReaderMessage(model, hosted, message)
        ? updated(model, message)
        : hostedUpdate(model, hosted, message),
  });

/**
 * Whether the reader of a hosted PRD answers a Message itself: its pane controls, and its passage
 * selection and detail panel. The PRD stays loaded on its history and revision screens, but a passage
 * is selected to comment on only in the reader of the PRD as it is now.
 */
const isReaderMessage = (model: Model, hosted: HostedModel, message: Message): boolean => {
  const isShown = Opened.guards.Shown(hosted.documents.opened);
  return (
    (isPrdPaneControl(message) && (isShown || isReadingRevision(hosted))) ||
    (isSelectedPassage(message) && isShown && isAtReader(hosted)) ||
    (isShown &&
      (isPanelControl(message) ||
        (Message.is("PressedEscape")(message) && isEscapeForPanel(model, hosted))))
  );
};

/**
 * Escape closes the detail panel, a comment thread in the hosted reader, one step at a time. The
 * sharing dialog and the workspace switcher, which are over the reader, take it first.
 */
const isEscapeForPanel = (model: Model, hosted: HostedModel): boolean =>
  Array.isReadonlyArrayNonEmpty(model.detail) &&
  Dialog.guards.Closed(hosted.sharing.dialog) &&
  !(Account.guards.SignedIn(hosted.account) && !Switcher.guards.Closed(hosted.account.switcher));

/** The route is the reader of a PRD, not its history or one of its revisions. */
const isAtReader = (hosted: HostedModel): boolean =>
  Option.exists(hosted.maybeRoute, HostedRoute.guards.Reader);

/** A revision's text is on the screen, in the same reader as a PRD, so its pane controls work. */
const isReadingRevision = (hosted: HostedModel): boolean =>
  History.guards.Open(hosted.history) && Reading.guards.Read(hosted.history.reading);

/**
 * What the PRD pane does by itself, which the hosted reader of a PRD keeps: folding a section or
 * all of them, copying a section's ID, and following the section at the top.
 */
const isPrdPaneControl = Message.isAnyOf([
  "ChangedOutlineQuery",
  "ClickedOutlineSection",
  "CompletedFocusOutlineEntry",
  "CompletedScrollPrdSection",
  "PressedOutlineArrow",
  "ClickedCondensePrd",
  "ClickedPrdHeading",
  "ClickedSectionId",
  "CompletedCopySectionId",
  "ScrolledPrd",
]);

/**
 * What the detail panel and the passage selection do by themselves, which the hosted reader of a PRD
 * keeps for its comment threads: closing or stepping back in the panel, and a selection that ended.
 */
const isPanelControl = Message.isAnyOf([
  "ClearedPassageSelection",
  "ClickedCloseDetail",
  "ClickedTrailStep",
]);

/** A passage selected to comment on. */
const isSelectedPassage = Message.is("SelectedPassage");

// THE ADDRESS

/** The messages that resolve a waiting link again, so a step that went missing is replaced. */
const isLinkArrival = Message.isAnyOf(["ReceivedPatch", "ReceivedSession"]);

const isTraceSettled = Message.is("SettledLoadTrace");

const isUrlChange = Message.is("ChangedUrl");

/**
 * A link's history written one entry per step: `replaceUrl` with its first step, then `pushUrl`
 * for each longer prefix, so Back walks a link opened in a new window one step at a time.
 */
const stepByStep = (link: Link) =>
  Array.map(
    Array.getSomes(Array.map(link, (_, index) => linkRoute.print(Array.take(link, index + 1)))),
    (path, index) => (index === 0 ? ReplaceUrl.make({ path }) : PushUrl.make({ path })),
  );

/**
 * What an update writes to the address, from the model before it and after it:
 *
 * - A `ChangedUrl` came from the address, so it writes nothing.
 * - The first trace opens the link that waited for it, written one entry per step.
 * - A patch or session that leaves a waiting link's step missing replaces the address.
 * - Any other message that changes `linkOf` pushes the new link.
 */
const addressWritten = (model: Model, message: Message, next: Model) => {
  const link = linkOf(next);
  const isFirstTrace =
    isTraceSettled(message) &&
    LinkNavigation.guards.AwaitingTrace(model.navigation) &&
    Option.isSome(traceOf(next));
  const written = (write: typeof PushUrl | typeof ReplaceUrl) =>
    Array.fromOption(Option.map(linkRoute.print(link), (path) => write.make({ path })));
  return isUrlChange(message)
    ? []
    : isFirstTrace
      ? stepByStep(link)
      : linkEquivalence(linkOf(model), link)
        ? []
        : written(isLinkArrival(message) ? ReplaceUrl : PushUrl);
};

/**
 * Keeps the address bar and the browser history in step with what is open: the application's
 * update is `withAddress(update)`. Pinning, opening a task or a spec section, moving along the
 * trail, Escape, opening the code view and selecting in it each become one history entry, so Back
 * undoes them one at a time.
 */
export const withAddress =
  (inner: (model: Model, message: Message) => Return) =>
  (model: Model, message: Message): Return => {
    const result = inner(model, message);
    return {
      commands: Array.appendAll(
        Option.getOrElse(Option.fromUndefinedOr(result.commands), () => []),
        addressWritten(model, message, result.model),
      ),
      model: result.model,
    };
  };

const copyLink = (model: Model, path: string): Return => {
  const clipboard = startCopy(model.clipboard, CopyTarget.Link({ path }));
  return {
    commands: [CopyLink.make({ path, request: clipboard.request })],
    model: UiStruct.evolve(model, { clipboard: () => clipboard }),
  };
};

// THE COMMAND MENU

const issuedBy = (result: Return): ReadonlyArray<Command.Issued<Message, never, never, "Effect">> =>
  Option.getOrElse(Option.fromUndefinedOr(result.commands), () => []);

/** The menu open on its first page, with nothing typed, and its input focused. */
const menuOpened = (model: Model, maybeReturnFocus: Option.Option<string>): Return => ({
  commands: [FocusMenuInput.make()],
  model: UiStruct.evolve(model, {
    maybeMenu: () => Option.some({ active: 0, maybeReturnFocus, page: "root", query: "" }),
  }),
});

/** The menu closed, and focus given back to the element it opened from. */
const menuClosed = (model: Model): Return =>
  Option.match(model.maybeMenu, {
    onNone: () => ({ model }),
    onSome: ({ maybeReturnFocus }) => ({
      commands: Array.map(Array.fromOption(maybeReturnFocus), (id) => FocusMenuReturn.make({ id })),
      model: UiStruct.evolve(model, { maybeMenu: () => Option.none() }),
    }),
  });

/** The open menu changed; with no menu open there is nothing to change. */
const inMenu = (model: Model, change: (menu: Menu) => Menu): Model =>
  Option.match(model.maybeMenu, {
    onNone: () => model,
    onSome: (menu) => UiStruct.evolve(model, { maybeMenu: () => Option.some(change(menu)) }),
  });

/** Every finished trunk open, or every one folded. */
const trunksSet = (model: Model, isOpen: boolean): Model =>
  UiStruct.evolve(model, {
    reader: (reader) =>
      UiStruct.evolve(reader, {
        unfolded: () =>
          Record.fromEntries(Array.map(trunksOf(model), (trunk) => [trunk.root, isOpen] as const)),
      }),
  });

/** The menu's first page, with nothing typed and the first result active. */
const firstPage = (menu: Menu): Menu =>
  UiStruct.evolve(menu, { active: () => 0, page: () => "root", query: () => "" });

/** Up or Down: the next result, wrapping at the ends, scrolled to so it is not offscreen. */
const menuMoved = (model: Model, step: -1 | 1): Return => {
  const count = Array.length(menuResultsOf(model));
  const moved = inMenu(model, (menu) =>
    UiStruct.evolve(menu, { active: (active) => wrappedIndex(active, step, count) }),
  );
  return {
    commands: Array.flatMap(Array.fromOption(moved.maybeMenu), (menu) =>
      count > 0 ? [ScrollMenuResult.make({ index: menu.active })] : [],
    ),
    model: moved,
  };
};

/**
 * Enter or a click: the result runs. A search result closes the menu and sets the search to the
 * query, with the result active, as selecting it in fuzzy search does; a list with no query is
 * searched for the result's title. A command closes the menu and sends its message, except one
 * that opens a page.
 */
const menuRan = (model: Model, menu: Menu, result: MenuResult): Return =>
  MenuAction.match(result.action, {
    Run: ({ command }) =>
      Option.match(commandMessageOf(model, command), {
        onNone: () => ({ model }),
        onSome: (message) => {
          // A page's command keeps the menu open on that page.
          if (Message.is("OpenedMenuPage")(message)) {
            return updated(model, message);
          }
          const closed = menuClosed(model);
          const ran = updated(closed.model, message);
          return { commands: Array.appendAll(issuedBy(closed), issuedBy(ran)), model: ran.model };
        },
      }),
    Select: ({ node }) => {
      const closed = menuClosed(model);
      const query = String.isEmpty(String.trim(menu.query)) ? result.title : menu.query;
      const selected = selectedResult(
        UiStruct.evolve(closed.model, {
          search: (search) => queried(search, traceOf(model), query),
        }),
        node,
      );
      return {
        commands: Array.appendAll(issuedBy(closed), issuedBy(selected)),
        model: selected.model,
      };
    },
  });

/** Escape, or Backspace on an empty query: back to the first page; from the first page, closed. */
const menuEscaped = (model: Model): Return =>
  Option.match(model.maybeMenu, {
    onNone: () => ({ model }),
    onSome: (menu) =>
      menu.page === "root" ? menuClosed(model) : { model: inMenu(model, firstPage) },
  });

/**
 * Escape on the reader: with the detail panel open it goes back one step, which closes the panel
 * at the first; then an open links list closes; then a chain in the stacks pane gives way to every
 * stack; otherwise it unpins, which takes a linked PRD passage with the pin, and clears a linked
 * stack's focus. On any other screen it does nothing.
 */
const escapedOnReader = (model: Model): Return =>
  Screen.guards.Reader(model.screen)
    ? Array.match(model.detail, {
        onEmpty: () =>
          Option.isSome(model.reader.maybeLinksOpen)
            ? {
                model: UiStruct.evolve(model, {
                  reader: (reader) =>
                    UiStruct.evolve(reader, { maybeLinksOpen: () => Option.none() }),
                }),
              }
            : Option.isSome(model.reader.maybeChained)
              ? { model: withoutChain(model) }
              : {
                  model: UiStruct.evolve(unmarked(model), {
                    clipboard: dismissCopy,
                    reader: (reader) =>
                      UiStruct.evolve(reader, {
                        maybeFocus: () => Option.none(),
                        maybeLinkedStatement: () => Option.none(),
                        maybePassage: Option.filter((passage) => !isPrdSection(passage.section)),
                        maybePinned: () => Option.none(),
                      }),
                  }),
                },
        onNonEmpty: (trail) => detailTrailed(model, wentBack(trail)),
      })
    : { model };

const updated = (model: Model, message: Message): Return =>
  Message.match(message, {
    // Back, Forward or a hash change opens the address's link without writing history. The address
    // of what is already open, such as the viewer's own entry, does nothing, except that it drops a
    // different link still waiting for the first trace. A path that is not a link opens nothing and
    // says why.
    ChangedUrl: ({ url }) =>
      Result.match(linkRoute.parse(url), {
        onFailure: (error) => ({
          model: UiStruct.evolve(clearedForLink(model), {
            maybeLinkNotice: () => noticeOf(Result.fail(error)),
            navigation: () => LinkNavigation.Idle(),
          }),
        }),
        onSuccess: (link) =>
          linkEquivalence(link, linkOf(model))
            ? {
                model:
                  !LinkNavigation.guards.Idle(model.navigation) &&
                  !linkEquivalence(model.navigation.link, link)
                    ? UiStruct.evolve(model, { navigation: () => LinkNavigation.Idle() })
                    : model,
              }
            : openLink(model, link),
      }),
    // An anchor goes where the browser would take it without routing.
    ClickedLink: ({ request }) => ({
      commands: [
        LoadUrl.make({
          href: UrlRequest.match(request, {
            External: ({ href }) => href,
            Internal: ({ url }) => hrefOfUrl(url),
          }),
        }),
      ],
      model,
    }),
    CompletedNavigation: () => ({ model }),
    // A hosted screen's fact reaches a build with no hosted screens only by mistake.
    Hosted: () => ({ model }),
    // Back to the plan changes only the screen: what the reader holds stayed.
    // The reader is drawn again, so the PRD is scrolled back to the section it was on.
    ClickedBackToPlan: () => ({
      commands: readingPlaceKept(model),
      model: UiStruct.evolve(model, { screen: () => Screen.Reader() }),
    }),
    // A card opens or closes alone, to the opposite of what it shows now.
    ClickedCardHeader: ({ id }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, { opened: Record.set(id, !isOpenCard(reader, id)) }),
      }),
    }),
    // The control sets every card to its density, so the cards opened apart from it are forgotten.
    ClickedDensity: ({ density }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) => UiStruct.evolve(reader, { density: () => density, opened: () => ({}) }),
      }),
    }),
    // A PRD section opens or closes alone, to the opposite of what it shows now.
    // A section shown open only because it holds what a reference marked closes, and the mark ends.
    ClickedPrdHeading: ({ id }) => ({
      model: UiStruct.evolve(unmarked(model), {
        reader: (reader) =>
          UiStruct.evolve(reader, {
            prdOpened: Record.set(
              id,
              !(
                isOpenPrdSection(reader, id) ||
                Option.exists(traceOf(model), (trace) =>
                  Array.contains(
                    holdingSectionsOf(trace, Option.toArray<string>(model.reader.maybeMarked)),
                    id,
                  ),
                )
              ),
            ),
          }),
      }),
    }),
    // A finished trunk folds or unfolds on its own: it sends no command and is not in the link.
    ClickedSegment: ({ root }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, {
            unfolded: Record.set(
              root,
              !Option.getOrElse(Record.get(reader.unfolded, root), () => false),
            ),
          }),
      }),
    }),
    // Collapsing or expanding every section forgets the sections opened or closed on their own.
    ClickedCondensePrd: () => ({
      model: UiStruct.evolve(unmarked(model), {
        reader: (reader) =>
          UiStruct.evolve(reader, { isPrdCondensed: Boolean.not, prdOpened: () => ({}) }),
      }),
    }),
    // A task row or a chip starts a new trail on that task.
    ClickedTask: ({ id }) => detailTrailed(unmarked(model), openedOn({ id, kind: "task" })),
    // A chip opens the detail as a task row does, and the stacks pane shows the task's chain.
    ClickedChip: ({ id }) =>
      UiStruct.evolve(detailTrailed(unmarked(model), openedOn({ id, kind: "task" })), {
        model: (opened) =>
          UiStruct.evolve(opened, {
            reader: (reader) =>
              UiStruct.evolve(reader, {
                chainOpened: () => ({}),
                maybeChained: () => Option.some(id),
              }),
          }),
      }),
    // A run in the chain opens or folds on its own: it sends no command and is not in the link.
    ClickedChainRun: ({ first }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, {
            chainOpened: Record.set(
              first,
              !Option.getOrElse(Record.get(reader.chainOpened, first), () => false),
            ),
          }),
      }),
    }),
    ClickedAllStacks: () => ({ model: withoutChain(model) }),
    ClickedDetailNode: ({ node }) => detailTrailed(unmarked(model), extendedBy(model.detail, node)),
    ClickedTrailStep: ({ index }) => detailTrailed(unmarked(model), cutBackTo(model.detail, index)),
    ClickedCloseDetail: () => ({
      model: UiStruct.evolve(unmarked(model), { detail: () => [], isCostOpen: () => false }),
    }),
    // A row's estimate opens its task with the cost block expanded, even when the task is shown.
    ClickedCostEstimate: ({ id }) => {
      const opened = detailTrailed(unmarked(model), openedOn({ id, kind: "task" }));
      return { ...opened, model: UiStruct.evolve(opened.model, { isCostOpen: () => true }) };
    },
    ClickedUsageBlock: () => ({ model: UiStruct.evolve(model, { isCostOpen: Boolean.not }) }),
    ClickedCardCost: ({ id }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, {
            costOpened: Record.set(
              id,
              !Option.getOrElse(Record.get(reader.costOpened, id), () => false),
            ),
          }),
      }),
    }),
    ClickedDismissLinkNotice: () => ({
      model: UiStruct.evolve(model, { maybeLinkNotice: () => Option.none() }),
    }),
    // An item in a folded section is shown first, so there is something to scroll to.
    ClickedTraceSection: ({ id }) => ({
      commands: [ScrollPrdSection.make({ id })],
      model: shownInPrd(documentRevealed(model), id),
    }),
    ClickedLayout: ({ layout }) => layoutChosen(model, layout),
    ClickedOutlineSection: ({ id }) => outlineSectionChosen(model, id),
    // The ledger's requirement opens the reader at it.
    ClickedLedgerRequirement: ({ id }) =>
      outlineSectionChosen(UiStruct.evolve(model, { layout: () => "reader" }), id),
    PressedOutlineArrow: ({ id, isDown }) =>
      Option.match(
        Option.flatMap(traceOf(model), (trace) =>
          neighbourOf(
            outlineOf(
              trace,
              currentOf(model.reader, searchedSectionOf(trace, previewedNodeOf(model))),
              model.reader.outlineQuery,
            ),
            id,
            isDown,
          ),
        ),
        {
          onNone: () => ({ model }),
          onSome: (next) => ({ commands: [FocusOutlineEntry.make({ id: next })], model }),
        },
      ),
    ChangedOutlineQuery: ({ query }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) => UiStruct.evolve(reader, { outlineQuery: () => query }),
      }),
    }),
    ClickedLedgerFilter: ({ filter }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) => UiStruct.evolve(reader, { ledgerFilter: () => filter }),
      }),
    }),
    // One row is open at a time; clicking the open one closes it.
    ClickedLedgerRow: ({ key }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, {
            maybeLedgerRow: (maybeRow) =>
              Option.contains(maybeRow, key) ? Option.none() : Option.some(key),
          }),
      }),
    }),
    CompletedFocusOutlineEntry: () => ({ model }),
    // "Open code" and a detail panel commit open the code view; a task or commit the trace lacks opens nothing.
    ClickedOpenCode: ({ id, maybeSha }) => codeOn(model, id, maybeSha),
    // The tree selects within the code view; with the reader showing there is no tree to click.
    ClickedTreeCommit: ({ sha }) =>
      Option.match(shownIn(model), {
        onNone: () => ({ model }),
        onSome: () =>
          Option.match(
            Option.flatMap(traceOf(model), (trace) => ownerOf(trace, sha)),
            {
              onNone: () => ({ model }),
              onSome: (task) => codeOn(model, task.id, Option.some(sha)),
            },
          ),
      }),
    ClickedTreeFile: ({ path }) => ({
      model: Option.match(
        Option.filter(shownIn(model), ({ code, task }) =>
          Array.contains(filesOf(task, code.shown), path),
        ),
        {
          onNone: () => model,
          onSome: ({ code }) =>
            UiStruct.evolve(model, {
              screen: () =>
                UiStruct.evolve(code, {
                  maybeFile: () => Option.some(path),
                  maybeLines: () => Option.none(),
                  maybeLinesHead: () => Option.none(),
                }),
            }),
        },
      ),
    }),
    ClickedTreeTask: ({ id }) =>
      Option.match(shownIn(model), {
        onNone: () => ({ model }),
        onSome: () => codeOn(model, id, Option.none()),
      }),
    ClickedCopyLink: ({ path }) => copyLink(model, path),
    ClickedCopyPassageLink: ({ section }) => passageLinkCopied(model, section),
    ClickedSectionId: ({ id }) => {
      const clipboard = startCopy(model.clipboard, CopyTarget.Section({ id }));
      return {
        commands: [CopySectionId.make({ id, request: clipboard.request })],
        model: UiStruct.evolve(model, { clipboard: () => clipboard }),
      };
    },
    // The pinned section stays current while the PRD scrolls.
    ClickedStatusLine: ({ id }) => pinClicked(model, id),
    ClickedItemAnnotation: ({ id }) => pinClicked(model, id),
    ClickedImplementsChip: ({ id }) => chipClicked(model, id),
    // A statement is not folded away: its section shows open while it is marked.
    ClickedPrdReference: ({ id }) => chipClicked(model, id),
    ClickedLinkedSection: ({ id }) => chipClicked(model, id),
    ClickedLinks: ({ id }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, { maybeLinksOpen: (maybeOpen) => pinToggled(maybeOpen, id) }),
      }),
    }),
    ClickedLinksTransitiveSwitch: () => ({
      model: UiStruct.evolve(model, {
        reader: (reader) =>
          UiStruct.evolve(reader, { isLinksTransitive: (isTransitive) => !isTransitive }),
      }),
    }),
    // A turn opens and closes; a turn that was never opened counts as closed. Opening it marks
    // its hunks in the diff, which scrolls to the first; closing the marked turn clears the marks.
    ClickedTurn: ({ id }) => {
      const isOpening = Boolean.not(
        Option.getOrElse(Record.get(model.openedTurns, id), () => false),
      );
      return {
        model: UiStruct.evolve(model, {
          maybeHighlightedTurn: (current) =>
            isOpening
              ? Option.some(HighlightedTurn.make({ from: "session", id }))
              : Option.filter(current, (turn) => turn.id !== id),
          openedTurns: Record.set(id, isOpening),
        }),
      };
    },
    // A hunk's mark opens its turn in the session pane, scrolls to it and marks the turn's hunks.
    ClickedHunkMark: ({ id }) => ({
      model: UiStruct.evolve(model, {
        maybeHighlightedTurn: () => Option.some(HighlightedTurn.make({ from: "diff", id })),
        maybeTurnScroll: () => Option.some(id),
        openedTurns: Record.set(id, true),
        turnScrollRequest: Number.increment,
      }),
    }),
    ClickedMoreOfTurn: ({ id }) => ({
      model: UiStruct.evolve(model, { fullTurns: Record.set(id, true) }),
    }),
    ClickedDiffStyle: ({ style }) => ({
      model: UiStruct.evolve(model, { diffStyle: () => style }),
    }),
    ClickedModelsSwitch: () => ({
      model: UiStruct.evolve(model, { isShowingModels: Boolean.not }),
    }),
    // The toolbar's search box opens the menu; focus returns to it when the menu closes.
    ClickedMenuTrigger: () =>
      Option.isSome(model.maybeMenu) ? { model } : menuOpened(model, Option.some(MENU_TRIGGER_ID)),
    ClickedMenuBackdrop: () => menuClosed(model),
    PressedMenuShortcut: ({ maybeReturnFocus }) =>
      Option.isSome(model.maybeMenu) ? menuClosed(model) : menuOpened(model, maybeReturnFocus),
    // A new query makes the best match active.
    ChangedMenuQuery: ({ query }) => {
      const typed = inMenu(model, (menu) =>
        UiStruct.evolve(menu, { active: () => 0, query: () => query }),
      );
      return {
        model: inMenu(typed, (menu) =>
          UiStruct.evolve(menu, { active: () => firstActiveOf(typed) }),
        ),
      };
    },
    OpenedMenuPage: ({ page }) => ({
      // A click on a page's result took focus from the input, so it goes back.
      commands: [FocusMenuInput.make()],
      model: inMenu(model, (menu) =>
        UiStruct.evolve(menu, { active: () => 0, page: () => page, query: () => "" }),
      ),
    }),
    PressedMenuArrowDown: () => menuMoved(model, 1),
    PressedMenuArrowUp: () => menuMoved(model, -1),
    PressedMenuEnter: () =>
      Option.match(Option.all({ menu: model.maybeMenu, result: activeResultOf(model) }), {
        onNone: () => ({ model }),
        onSome: ({ menu, result }) => menuRan(model, menu, result),
      }),
    PressedMenuEscape: () => menuEscaped(model),
    PressedMenuBackspace: () =>
      Option.exists(model.maybeMenu, (menu) => String.isEmpty(menu.query))
        ? menuEscaped(model)
        : { model },
    PressedMenuTab: () => ({ model }),
    // Focus left the input without the menu closing, as a click on a heading does: it comes back.
    BlurredMenuInput: () =>
      Option.isSome(model.maybeMenu) ? { commands: [FocusMenuInput.make()], model } : { model },
    ClickedFoldTrunks: () => ({ model: trunksSet(model, false) }),
    ClickedUnfoldTrunks: () => ({ model: trunksSet(model, true) }),
    HoveredMenuResult: ({ index }) => ({
      model: inMenu(model, (menu) => UiStruct.evolve(menu, { active: () => index })),
    }),
    ClickedMenuResult: ({ index }) =>
      Option.match(
        Option.all({
          menu: model.maybeMenu,
          result: Array.get(menuResultsOf(model), index),
        }),
        {
          onNone: () => ({ model }),
          onSome: ({ menu, result }) =>
            menuRan(
              inMenu(model, (current) => UiStruct.evolve(current, { active: () => index })),
              menu,
              result,
            ),
        },
      ),
    ClickedResolvedNotesSwitch: () => ({
      model: UiStruct.evolve(model, { isShowingResolvedNotes: Boolean.not }),
    }),
    // A marker opens and closes; one that was never opened counts as closed.
    ClickedNoteMarker: ({ id }) => ({
      model: UiStruct.evolve(model, {
        openedNotes: (opened) =>
          Record.set(
            opened,
            id,
            Boolean.not(Option.getOrElse(Record.get(opened, id), () => false)),
          ),
      }),
    }),
    // A note's anchor is a link, so it opens as one the address holds does.
    ClickedNoteLink: ({ path }) =>
      Result.match(decodeLink(path), {
        onFailure: (error) => ({
          model: UiStruct.evolve(model, { maybeLinkNotice: () => noticeOf(Result.fail(error)) }),
        }),
        onSuccess: (link) => openLink(model, link),
      }),
    // The room is unknown once the socket is gone, so nobody is shown and you are no one.
    ClosedPresence: () => ({
      model: UiStruct.evolve(model, {
        presenceConnection: () => PresenceConnection.Disconnected(),
      }),
    }),
    ClearedPassageSelection: () => ({
      model: UiStruct.evolve(model, { maybeSelectedPassage: () => Option.none() }),
    }),
    SelectedPassage: ({ quote, section }) => ({
      model: UiStruct.evolve(model, {
        maybeSelectedPassage: () => Option.some({ quote, section }),
      }),
    }),
    ClearedDiffLines: () => ({ model: linesCleared(model) }),
    SelectedDiffLines: ({ end, maybeHead, path, side, start }) => ({
      model: linesSelected(
        model,
        path,
        decodeLines({ end, kind: "lines", side, start }),
        maybeHead,
      ),
    }),
    CompletedCopyLink: ({ isCopied, request, path }) => ({
      model: UiStruct.evolve(model, {
        clipboard: (state) => finishCopy(state, request, CopyTarget.Link({ path }), isCopied),
      }),
    }),
    CompletedCopySectionId: ({ isCopied, request, id }) => ({
      model: UiStruct.evolve(model, {
        clipboard: (state) => finishCopy(state, request, CopyTarget.Section({ id }), isCopied),
      }),
    }),
    CompletedFocusDetailHeading: () => ({ model }),
    CompletedScrollPrdSection: () => ({ model }),
    CompletedFocusMenuInput: () => ({ model }),
    CompletedFocusMenuReturn: () => ({ model }),
    CompletedScrollMenuResult: () => ({ model }),
    CompletedScrollSearchTargets: () => ({ model }),
    CompletedScrollLinkTargets: () => ({ model }),
    // Until a person moves its divider, the stacks pane is as wide as its chart.
    CompletedScrollStacks: ({ maybeChartWidth }) => ({
      model: Option.match(
        Option.filter(maybeChartWidth, () => model.stacksSizing === "followChart"),
        {
          onNone: () => model,
          onSome: (width) =>
            UiStruct.evolve(model, { widths: (widths) => fittedTo(widths, "stacks", width) }),
        },
      ),
    }),
    CompletedRenderDiff: () => ({ model }),
    CompletedDrawDiagram: () => ({ model }),
    HoveredNode: ({ node }) => ({
      model: UiStruct.evolve(unmarked(model), { maybeHovered: () => Option.some(node) }),
    }),
    LeftNode: () => ({ model: UiStruct.evolve(model, { maybeHovered: () => Option.none() }) }),
    MeasuredWires: ({ measured }) => ({
      model: UiStruct.evolve(model, { maybeMeasuredWires: () => Option.some(measured) }),
    }),
    OpenedPresence: () => ({
      model: UiStruct.evolve(model, {
        presenceConnection: (connection) =>
          PresenceConnection.guards.Connecting(connection)
            ? PresenceConnection.AwaitingRoom()
            : connection,
      }),
    }),
    PressedArrowOnDivider: ({ key, pane }) => ({
      model: UiStruct.evolve(model, {
        stacksSizing: dividerUsed(pane),
        widths: (widths) => resized(widths, pane, deltaOf(pane, stepOf(key))),
      }),
    }),
    // One resize at a time: a second finger cannot take it over.
    PressedDivider: ({ maybeWidth, pane, pointerId, x }) => ({
      model: Resize.guards.Resizing(model.resize)
        ? model
        : UiStruct.evolve(model, {
            stacksSizing: dividerUsed(pane),
            resize: () =>
              Resize.Resizing({
                pane,
                pointerId,
                // The rendered width, which the grid may hold below the chosen one.
                startWidth: Option.getOrElse(maybeWidth, () => model.widths[pane]),
                startX: x,
              }),
          }),
    }),
    // A move with no button held means the release was missed: the resize ends there.
    MovedResizePointer: ({ buttons, pointerId, x }) => ({
      model: Option.match(resizeByPointer(model.resize, pointerId), {
        onNone: () => model,
        onSome: (resizing) =>
          buttons === NO_BUTTONS
            ? UiStruct.evolve(model, { resize: () => Resize.Idle() })
            : UiStruct.evolve(model, { widths: (widths) => draggedTo(widths, resizing, x) }),
      }),
    }),
    ReleasedResizePointer: ({ pointerId }) => ({
      model: Option.match(resizeByPointer(model.resize, pointerId), {
        onNone: () => model,
        onSome: () => UiStruct.evolve(model, { resize: () => Resize.Idle() }),
      }),
    }),
    // An open menu takes it first: it goes back a page or closes, and nothing behind it changes.
    // Then a search clears, as it does from the search it was made in. The rest is the reader's key:
    // on any other screen it does nothing. With the detail panel open it goes back one step, which
    // closes the panel at the first; then an open links list closes; then a chain in the stacks
    // pane gives way to every stack; otherwise it unpins, which takes a linked PRD passage with
    // the pin, and clears a linked stack's focus.
    PressedEscape: () =>
      Option.isSome(model.maybeMenu)
        ? menuEscaped(model)
        : !SearchState.guards.Blank(model.search)
          ? { model: UiStruct.evolve(model, { search: () => NO_SEARCH }) }
          : escapedOnReader(model),
    // A patch that arrived stays in the model, loaded or failed, so selecting it again draws it
    // without a fetch, or fetches it again after a failure. A link waiting for data is resolved again.
    ReceivedPatch: ({ path, result }) =>
      reopened(
        UiStruct.evolve(model, {
          patches: Record.set(
            path,
            Result.match(result, {
              onFailure: (reason) => PatchData.Failed({ message: reason }),
              onSuccess: (text) => PatchData.Loaded({ text }),
            }),
          ),
        }),
        LinkResource.Patch({ path }),
      ),
    ReceivedSession: ({ id, result }) =>
      reopened(
        UiStruct.evolve(model, {
          sessions: Record.set(
            id,
            Result.match(result, {
              onFailure: (reason) => SessionData.Failed({ message: reason }),
              onSuccess: (session) => SessionData.Loaded({ session }),
            }),
          ),
        }),
        LinkResource.Session({ id }),
      ),
    ReceivedPresence: ({ presence }) => ({
      model: UiStruct.evolve(model, {
        presenceConnection: (connection) =>
          PresenceConnection.guards.Disconnected(connection)
            ? connection
            : PresenceConnection.Joined({
                room: presence,
                readers: keptReaders(
                  roomReaders(connection),
                  readersOf(presence.participants, presence.you),
                ),
              }),
      }),
    }),
    // Only the section at the top changes on a scroll.
    ScrolledPrd: ({ id }) => ({
      model: UiStruct.evolve(model, {
        reader: (reader) => UiStruct.evolve(reader, { maybeAtTop: () => Option.some(id) }),
      }),
    }),
    // A refreshed trace is searched again: a result that is gone loses its marks and its chain. A
    // task chain whose focus is gone is cleared.
    // The first trace opens the link that was waiting for it.
    SettledLoadTrace: ({ result }) => {
      const settled = chainReconciled(UiStruct.evolve(model, { trace: settledTrace(result) }));
      const searched = UiStruct.evolve(settled, {
        search: (search) => refreshed(search, loadedTraceOf(settled.trace)),
      });
      return LinkNavigation.guards.AwaitingTrace(model.navigation)
        ? openLink(searched, model.navigation.link)
        : { model: searched };
    },
  });

// COMMAND

/** Moves focus to the heading of the detail panel that just opened or changed its node. */
export const FocusDetailHeading = Command.make("FocusDetailHeading", { args: {} }, () =>
  focusElement(`#${DETAIL_HEADING_ID}`).pipe(
    Effect.ignore,
    Effect.as(Message.CompletedFocusDetailHeading()),
  ),
);

/** The heading of a PRD section in the PRD pane, the list item or the statement with that ID; the document's own title is not one. */
const prdHeadingSelector = (id: PrdReference): string =>
  `[data-section="${id}"]:not([data-title]), [data-item="${id}"], [data-statement="${id}"]`;

/** Moves focus to a section's entry in the outline. */
export const FocusOutlineEntry = Command.make(
  "FocusOutlineEntry",
  { args: { id: PrdSectionId } },
  ({ id }) =>
    focusElement(outlineEntrySelector(id)).pipe(
      Effect.ignore,
      Effect.as(Message.CompletedFocusOutlineEntry()),
    ),
);

/** Scrolls the PRD pane so a section's heading, an item or a statement is at its top. */
export const ScrollPrdSection = Command.make(
  "ScrollPrdSection",
  { args: { id: PrdReference } },
  ({ id }) =>
    scrollElementIntoView(prdHeadingSelector(id), "start").pipe(
      Effect.ignore,
      Effect.as(Message.CompletedScrollPrdSection()),
    ),
);

/** Scrolls to each target in turn: the first of its selectors that matches, or none. */
const scrolledTo = (targets: ReadonlyArray<ScrollTarget>) =>
  Effect.forEach(
    targets,
    ({ block, selectors }) =>
      Effect.firstSuccessOf(
        Array.map(selectors, (selector) => scrollElementIntoViewAfterPaint(selector, block)),
      ).pipe(Effect.ignore),
    { discard: true },
  );

/**
 * Brings what a selected result points at into view, each target in its own pane. A target whose
 * element is not in the page, such as a prose block still to be rendered, falls back to the next
 * selector; one that has none is left alone.
 */
export const ScrollSearchTargets = Command.make(
  "ScrollSearchTargets",
  { args: { targets: Schema.Array(ScrollTarget) } },
  ({ targets }) => scrolledTo(targets).pipe(Effect.as(Message.CompletedScrollSearchTargets())),
);

/**
 * Brings each step a link opened into view, in the link's order, so a pane that holds several ends
 * on the deepest. A step whose element is not in the page falls back as a search target does.
 */
export const ScrollLinkTargets = Command.make(
  "ScrollLinkTargets",
  { args: { targets: Schema.Array(ScrollTarget) } },
  ({ targets }) => scrolledTo(targets).pipe(Effect.as(Message.CompletedScrollLinkTargets())),
);

/** Writes a section's ID to the clipboard, and says whether the browser took it. */
export const CopySectionId = Command.make(
  "CopySectionId",
  { args: { id: PrdSectionId, request: Schema.Int } },
  ({ id, request }) =>
    Effect.tryPromise({
      catch: () => "The browser refused to copy",
      try: () => navigator.clipboard.writeText(id),
    }).pipe(
      Effect.result,
      Effect.map((result) =>
        Message.CompletedCopySectionId({ id, request, isCopied: Result.isSuccess(result) }),
      ),
    ),
);

/** Writes a link to the clipboard, with the page's origin in front of its path, and says whether the browser took it. */
export const CopyLink = Command.make(
  "CopyLink",
  { args: { path: Schema.String, request: Schema.Int } },
  ({ path, request }) =>
    Effect.tryPromise({
      catch: () => "The browser refused to copy",
      try: () => navigator.clipboard.writeText(`${location.origin}${path}`),
    }).pipe(
      Effect.result,
      Effect.map((result) =>
        Message.CompletedCopyLink({ path, isCopied: Result.isSuccess(result), request }),
      ),
    ),
);

export const LoadTrace = Command.make("LoadTrace", { args: {} }, () =>
  loadTraceOnce().pipe(
    Effect.result,
    Effect.map((result) => Message.SettledLoadTrace({ result })),
  ),
);
