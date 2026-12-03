import { atLeast, type Revision, type RevisionBody } from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import {
  Array,
  Effect,
  Equal,
  Option,
  Order,
  Predicate,
  Result,
  Schema,
  Struct,
  pipe,
} from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import type { Return } from "../update.ts";
import { fetchDocument, fetchRevision, fetchRevisions, restoreRevision } from "./api.ts";
import { SaveFailure } from "./editorModel.ts";
import { History, HistoryMessage, Reading, revisionsOfKind, type Loaded } from "./historyModel.ts";
import { prdTraceOf } from "./prdTrace.ts";
import { Guarded, guard } from "./guard.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import { HostedRoute } from "./route.ts";

// WHAT THE HISTORY DOES. `update.ts` calls `historyEntered` when a route opens and
// `historyUpdated` for each `HistoryMessage`; nothing else of it is shared.

/** A fact of the history, as the hosted Message that carries it. */
export const historyMessage = (message: HistoryMessage) =>
  hostedMessage(HostedMessage.History({ message }));

type Commands = NonNullable<Return["commands"]>;

type Open = Extract<History, { readonly _tag: "Open" }>;

// COMMANDS

/** The revisions of each kind a document has: the PRD's, then the spec's when there is a spec. */
const fetchLists = (document: string, isSpecListed: boolean) =>
  Effect.map(
    Effect.all(
      [
        fetchRevisions(document, "prd"),
        isSpecListed ? fetchRevisions(document, "spec") : Effect.succeed([]),
      ],
      { concurrency: "unbounded" },
    ),
    ([prd, spec]) => Array.appendAll(prd, spec),
  );

/** The document, its revisions of each kind it has and, when the address names one, that revision's text. */
const loadHistory = Effect.fn("loadHistory")(function* (
  document: string,
  maybeRevision: Option.Option<string>,
) {
  const view = yield* fetchDocument(document).pipe(Effect.mapError((refused) => refused.message));
  const [revisions, maybeBody] = yield* Effect.all(
    [
      fetchLists(view.id, Option.isSome(Option.fromNullOr(view.current.spec))),
      Option.match(maybeRevision, {
        onNone: () => Effect.succeedNone,
        onSome: (revision) => Effect.asSome(fetchRevision(view.id, revision)),
      }),
    ],
    { concurrency: "unbounded" },
  );
  return { maybeBody, revisions, view } satisfies Loaded;
});

/** Asks for a PRD's revisions, and the text of the one the address names. */
export const LoadHistory = Command.make(
  "LoadHistory",
  {
    args: { document: Schema.String, maybeRevision: Schema.Option(Schema.String) },
    mode: "switch",
  },
  ({ document, maybeRevision }) =>
    loadHistory(document, maybeRevision).pipe(
      Effect.result,
      Effect.map((result) =>
        historyMessage(HistoryMessage.SettledLoad({ document, maybeRevision, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks `GET /api/documents/:id/revisions/:rev` for the text of one revision. */
export const ReadRevision = Command.make(
  "ReadRevision",
  { args: { document: Schema.String, revision: Schema.String }, mode: "switch" },
  ({ document, revision }) =>
    fetchRevision(document, revision).pipe(
      Effect.result,
      Effect.map((result) =>
        historyMessage(HistoryMessage.SettledReadRevision({ document, result, revision })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for a document's revisions again, when a restore found newer ones than the list showed. */
export const ReloadRevisions = Command.make(
  "ReloadRevisions",
  { args: { document: Schema.String, isSpecListed: Schema.Boolean }, mode: "switch" },
  ({ document, isSpecListed }) =>
    fetchLists(document, isSpecListed).pipe(
      Effect.result,
      Effect.map((result) => historyMessage(HistoryMessage.SettledReload({ document, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks `POST /api/documents/:id/restore` to save `revision`'s text on top of `base`. */
export const RestoreRevision = Command.make(
  "RestoreRevision",
  { args: { base: Schema.String, document: Schema.String, revision: Schema.String } },
  ({ base, document, revision }) =>
    restoreRevision(document, { base, revision }).pipe(
      Effect.result,
      Effect.map((result) =>
        historyMessage(HistoryMessage.SettledRestore({ document, result, revision })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

// THE MODEL

const withHistory = (model: Model, hosted: HostedModel, history: History): Model =>
  UiStruct.evolve(model, {
    maybeHosted: () => Option.some(UiStruct.evolve(hosted, { history: () => history })),
  });

// ENTERING AND LEAVING A ROUTE

/** The document and revision a history route names; none for any other route. */
const wantedOf = (maybeRoute: Option.Option<HostedRoute>) =>
  Option.flatMap(maybeRoute, (route) =>
    HostedRoute.guards.History(route)
      ? Option.some({
          document: route.params.document,
          maybeRevision: Option.none<string>(),
          workspace: route.params.workspace,
        })
      : HostedRoute.guards.Revision(route)
        ? Option.some({
            document: route.params.document,
            maybeRevision: Option.some(route.params.revision),
            workspace: route.params.workspace,
          })
        : Option.none(),
  );

/**
 * A question about a restore that was not yet confirmed is dropped when the screen moves to another
 * revision, so Confirm never restores a revision other than the one in front of the person. A
 * restore already on its way keeps its question: its answer is matched to it.
 */
const unconfirmed =
  (open: Open) =>
  (maybeAsked: Option.Option<string>): Option.Option<string> =>
    open.isRestoring ? maybeAsked : Option.none();

/** The revision's text in the reader: its trace is built once, here, not on each draw. */
const readOf = (open: Open, body: RevisionBody): Reading =>
  Reading.Read({ body, trace: prdTraceOf(open.view.title, body.markdown) });

/** What a route that names a revision (or none) does to a list that is open: the text is asked for once. */
const readingFor = (
  open: Open,
  maybeRevision: Option.Option<string>,
): { readonly commands: Commands; readonly history: History } =>
  Option.match(maybeRevision, {
    onNone: () => ({
      commands: [],
      history: Reading.guards.None(open.reading)
        ? open
        : UiStruct.evolve(open, {
            maybeAsked: unconfirmed(open),
            reading: () => Reading.None(),
          }),
    }),
    onSome: (revision) =>
      (Reading.guards.Read(open.reading) && open.reading.body.id === revision) ||
      ((Reading.guards.Loading(open.reading) || Reading.guards.Failed(open.reading)) &&
        open.reading.revision === revision)
        ? { commands: [], history: open }
        : {
            commands: [ReadRevision.make({ document: open.document, revision })],
            history: UiStruct.evolve(open, {
              maybeAsked: unconfirmed(open),
              reading: () => Reading.Loading({ revision }),
            }),
          },
  });

/**
 * What opening `maybeRoute` does to the history. The history route of a document is loaded when the
 * route is new, or when the Model holds nothing for it; moving between the list and one revision of
 * the same document asks for that revision alone. Any other route closes the history.
 */
export const historyEntered = (
  history: History,
  account: Account,
  maybeRoute: Option.Option<HostedRoute>,
  isShown: boolean,
): { readonly commands: Commands; readonly history: History } =>
  Option.match(wantedOf(maybeRoute), {
    onNone: () => ({
      commands: [],
      history: History.guards.Closed(history) ? history : History.Closed(),
    }),
    onSome: ({ document, maybeRevision, workspace }) => {
      const loading = {
        commands: [LoadHistory.make({ document, maybeRevision })],
        history: History.Loading({ document, maybeRevision }),
      };
      return !Option.exists(maybeRoute, (route) => Guarded.guards.Allowed(guard(route, account)))
        ? { commands: [], history }
        : History.guards.Open(history) &&
            history.document === document &&
            history.view.workspaceId === workspace
          ? readingFor(history, maybeRevision)
          : History.guards.Loading(history) &&
              history.document === document &&
              Equal.equals(history.maybeRevision, maybeRevision)
            ? { commands: [], history }
            : History.guards.Failed(history) && history.document === document && isShown
              ? { commands: [], history }
              : loading;
    },
  });

// THE MESSAGES

/** What the list keeps of a revision a response carried: its record, not its text. */
const listedOf = (body: RevisionBody): Revision => pipe(body, Struct.omit(["markdown"]));

/** The revisions newest first, one of each ID, from the ones listed and the ones just asked for. */
export const mergedRevisions = (
  listed: ReadonlyArray<Revision>,
  asked: ReadonlyArray<Revision>,
): ReadonlyArray<Revision> =>
  pipe(
    Array.appendAll(asked, listed),
    Array.dedupeWith((a, b) => a.id === b.id),
    Array.sortBy(Order.flip(Order.mapInput(Order.Number, (revision: Revision) => revision.number))),
  );

/** The newest revision of the kind of listed revision `id`: the base a restore of it is on top of. */
const baseOf = (open: Open, id: string): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(open.revisions, (revision) => revision.id === id),
    (revision) =>
      Option.map(Array.head(revisionsOfKind(open.revisions, revision.kind)), (latest) => latest.id),
  );

/** A sentence for a save that someone else's came before. */
const staleText = (number: number): string =>
  `Someone saved revision ${number} while you were looking. Nothing was restored.`;

/**
 * What a Message of the history does. `open` opens a route as a click on it would, which
 * `update.ts` provides, so this module does not import it. A Message that no longer matches what
 * the history holds (a late answer, a click on something no longer drawn) leaves the Model as it is.
 */
export const historyUpdated = (
  model: Model,
  hosted: HostedModel,
  fact: HistoryMessage,
  open: (model: Model, hosted: HostedModel, route: HostedRoute) => Return,
): Return => {
  const ignored: Return = { model };
  const history = hosted.history;
  const inOpen = (step: (open: Open) => Return): Return =>
    History.guards.Open(history) ? step(history) : ignored;
  const set = (next: History, commands: Commands = []): Return => ({
    commands,
    model: withHistory(model, hosted, next),
  });
  return HistoryMessage.match(fact, {
    ClickedCancelRestore: () =>
      inOpen((current) =>
        current.isRestoring || Option.isNone(current.maybeAsked)
          ? ignored
          : set(UiStruct.evolve(current, { maybeAsked: () => Option.none() })),
      ),
    // The base is the one pinned when the question opened, so a list that grows while the question
    // is open cannot move what the restore is on top of; a newer save then answers stale.
    ClickedConfirmRestore: () =>
      inOpen((current) =>
        Option.match(Option.all({ asked: current.maybeAsked, base: current.maybeBase }), {
          onNone: () => ignored,
          onSome: ({ asked, base }) =>
            current.isRestoring
              ? ignored
              : set(UiStruct.evolve(current, { isRestoring: () => true }), [
                  RestoreRevision.make({ base, document: current.document, revision: asked }),
                ]),
        }),
      ),
    ClickedRestore: ({ revision }) =>
      inOpen((current) =>
        !current.isRestoring &&
        atLeast(current.view.access, "edit") &&
        Option.isSome(baseOf(current, revision))
          ? set(
              UiStruct.evolve(current, {
                maybeAsked: () => Option.some(revision),
                maybeBase: () => baseOf(current, revision),
                maybeError: () => Option.none(),
                maybeRestored: () => Option.none(),
                maybeUnchanged: () => Option.none(),
              }),
            )
          : ignored,
      ),
    SettledLoad: ({ document, maybeRevision, result }) =>
      History.guards.Loading(history) &&
      history.document === document &&
      Equal.equals(history.maybeRevision, maybeRevision)
        ? Result.match(result, {
            onFailure: (error) => set(History.Failed({ document, error })),
            onSuccess: (loaded) =>
              set(
                !Option.exists(
                  wantedOf(hosted.maybeRoute),
                  ({ workspace }) => workspace === loaded.view.workspaceId,
                )
                  ? History.Failed({ document, error: "That PRD is not in this workspace." })
                  : History.Open({
                      document,
                      isRestoring: false,
                      maybeAsked: Option.none(),
                      maybeBase: Option.none(),
                      maybeError: Option.none(),
                      maybeRestored: Option.none(),
                      maybeUnchanged: Option.none(),
                      reading: Option.match(loaded.maybeBody, {
                        onNone: () => Reading.None(),
                        onSome: (body) =>
                          Reading.Read({
                            body,
                            trace: prdTraceOf(loaded.view.title, body.markdown),
                          }),
                      }),
                      revisions: loaded.revisions,
                      view: loaded.view,
                    }),
              ),
          })
        : ignored,
    SettledReadRevision: ({ document, result, revision }) =>
      inOpen((current) =>
        current.document === document &&
        Reading.guards.Loading(current.reading) &&
        current.reading.revision === revision
          ? Result.match(result, {
              onFailure: (error) =>
                set(
                  UiStruct.evolve(current, { reading: () => Reading.Failed({ error, revision }) }),
                ),
              // A revision the list does not hold was saved after it was read: it joins the list, so
              // the banner and Restore can name it, and the list is asked for again.
              onSuccess: (body) =>
                Array.some(current.revisions, (listed) => listed.id === body.id)
                  ? set(UiStruct.evolve(current, { reading: () => readOf(current, body) }))
                  : set(
                      UiStruct.evolve(current, {
                        reading: () => readOf(current, body),
                        revisions: (revisions) => mergedRevisions(revisions, [listedOf(body)]),
                      }),
                      [
                        ReloadRevisions.make({
                          document,
                          isSpecListed:
                            Predicate.isNotNull(current.view.current.spec) || body.kind === "spec",
                        }),
                      ],
                    ),
            })
          : ignored,
      ),
    SettledReload: ({ document, result }) =>
      inOpen((current) =>
        current.document === document && Result.isSuccess(result)
          ? set(
              UiStruct.evolve(current, {
                revisions: (revisions) => mergedRevisions(revisions, result.success),
              }),
            )
          : ignored,
      ),
    SettledRestore: ({ document, result, revision }) =>
      inOpen((current) =>
        current.isRestoring &&
        current.document === document &&
        Option.contains(current.maybeAsked, revision)
          ? Result.match(result, {
              onFailure: (failure) =>
                SaveFailure.match(failure, {
                  Refused: ({ message }) =>
                    set(
                      UiStruct.evolve(current, {
                        isRestoring: () => false,
                        maybeAsked: () => Option.none(),
                        maybeError: () => Option.some(message),
                      }),
                    ),
                  // Their revision joins the list, so the next restore is on top of it, and the list
                  // is asked for again, since more than theirs may have been saved.
                  Stale: ({ current: theirs }) =>
                    set(
                      UiStruct.evolve(current, {
                        isRestoring: () => false,
                        maybeAsked: () => Option.none(),
                        maybeError: () => Option.some(staleText(theirs.number)),
                        revisions: (revisions) =>
                          Array.some(revisions, (listed) => listed.id === theirs.id)
                            ? revisions
                            : Array.prepend(revisions, listedOf(theirs)),
                      }),
                      [
                        ReloadRevisions.make({
                          document,
                          isSpecListed: Predicate.isNotNull(current.view.current.spec),
                        }),
                      ],
                    ),
                }),
              // The new revision is at the top, and the others stay listed. A server that finds the
              // text already current adds nothing, and says which revision that is. A restore from
              // the revision's own page goes on to the list, where the new one shows; one that
              // finishes after the person opened another revision leaves them where they are.
              onSuccess: (made) => {
                const isListed = Array.some(current.revisions, (listed) => listed.id === made.id);
                // The text was already current when the answer is the revision the restore sat on; a
                // list that already holds the new one (a reload that came first) is not that.
                const isUnchanged = Option.contains(current.maybeBase, made.id);
                const isFromItsPage =
                  Reading.guards.Read(current.reading) && current.reading.body.id === revision;
                const restored = UiStruct.evolve(current, {
                  isRestoring: () => false,
                  maybeAsked: () => Option.none(),
                  maybeError: () => Option.none(),
                  maybeRestored: () => (isUnchanged ? Option.none() : Option.some(made.number)),
                  maybeUnchanged: () => (isUnchanged ? Option.some(made.number) : Option.none()),
                  reading: (reading) => (isFromItsPage ? Reading.None() : reading),
                  revisions: (revisions) =>
                    isListed ? revisions : Array.prepend(revisions, listedOf(made)),
                });
                return isFromItsPage &&
                  Option.exists(hosted.maybeRoute, HostedRoute.guards.Revision)
                  ? open(
                      withHistory(model, hosted, restored),
                      UiStruct.evolve(hosted, { history: () => restored }),
                      HostedRoute.History({
                        params: { document, workspace: current.view.workspaceId },
                      }),
                    )
                  : set(restored);
              },
            })
          : ignored,
      ),
  });
};
