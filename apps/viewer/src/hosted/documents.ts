import type { Me } from "@prddd/contract/hosted";
import { atLeast, type Document, type DocumentView } from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { HtmlFiles } from "@effect/ui/html";
import { Array, Effect, Number, Option, Record, Result, Schema, String, pipe } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import { ReplaceUrl } from "../route.ts";
import type { Return } from "../update.ts";
import {
  createDocument,
  fetchDocument,
  fetchDocuments,
  fetchEntitlements,
  importMarkdown,
  isDenied,
  renameDocument,
} from "./api.ts";
import {
  Action,
  DocumentsMessage,
  Directory,
  Opened,
  type DocumentsModel,
  type Loaded,
  type NewPrdDimension,
} from "./directory.ts";
import { Guarded, guard, isOpenAt, isReadable } from "./guard.ts";
import { HostedMessage } from "./message.ts";
import { Account, type HostedModel } from "./model.ts";
import { prdTraceOf, slugOfTitle } from "./prdTrace.ts";
import { HostedRoute, pathOfRoute } from "./route.ts";

// WHAT THE PRD LIST AND THE READER OF A HOSTED PRD DO. `update.ts` calls `entered` when a route
// opens and `documentsUpdated` for each `DocumentsMessage`; nothing else of it is shared.

/** A fact of the PRD list or the reader, as the hosted Message that carries it. */
export const documentsMessage = (message: DocumentsMessage) =>
  hostedMessage(HostedMessage.Documents({ message }));

// COMMANDS

/** Asks for the workspace's documents, filtered, and its entitlements, which the notes read. */
export const LoadWorkspace = Command.make(
  "LoadWorkspace",
  { args: { filter: Schema.String, workspace: Schema.String }, mode: "switch" },
  ({ filter, workspace }) =>
    Effect.all(
      { documents: fetchDocuments(workspace, filter), entitlements: fetchEntitlements(workspace) },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.result,
      Effect.map((result) =>
        documentsMessage(DocumentsMessage.SettledLoadWorkspace({ filter, result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks `GET /api/documents/:id` for the PRD the reader shows. */
export const LoadDocument = Command.make(
  "LoadDocument",
  { args: { document: Schema.String }, mode: "switch" },
  ({ document }) =>
    fetchDocument(document).pipe(
      Effect.result,
      Effect.map((result) =>
        documentsMessage(DocumentsMessage.SettledLoadDocument({ document, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks the workspace for a new PRD with no text yet. */
export const CreateDocument = Command.make(
  "CreateDocument",
  { args: { workspace: Schema.String } },
  ({ workspace }) =>
    createDocument(workspace, {}).pipe(
      Effect.result,
      Effect.map((result) =>
        documentsMessage(DocumentsMessage.SettledCreate({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Reads a chosen file and asks the workspace to keep it as a new PRD. */
export const ImportDocument = Command.make(
  "ImportDocument",
  { args: { file: Schema.instanceOf(File), workspace: Schema.String } },
  ({ file, workspace }) =>
    importMarkdown(workspace, file).pipe(
      Effect.result,
      Effect.map((result) =>
        documentsMessage(DocumentsMessage.SettledImport({ result, workspace })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Asks for a PRD's new title. */
export const RenameDocument = Command.make(
  "RenameDocument",
  { args: { id: Schema.String, title: Schema.String } },
  ({ id, title }) =>
    renameDocument(id, title).pipe(
      Effect.result,
      Effect.map((result) => documentsMessage(DocumentsMessage.SettledRename({ id, result }))),
      Effect.provide(FetchHttpClient.layer),
    ),
);

/** Writes the connect command to the clipboard, and says whether the browser took it. */
export const CopyConnect = Command.make(
  "CopyConnect",
  { args: { command: Schema.String } },
  ({ command }) =>
    Effect.tryPromise({
      catch: () => "The clipboard refused the command.",
      try: () => navigator.clipboard.writeText(command),
    }).pipe(
      Effect.result,
      Effect.map((result) =>
        documentsMessage(
          DocumentsMessage.CompletedCopyConnect({ isCopied: Result.isSuccess(result) }),
        ),
      ),
    ),
);

/** Opens the browser's file picker for the markdown to import. */
const pickImport = HtmlFiles.pick(
  ({ files }) => documentsMessage(DocumentsMessage.ChoseImportFiles({ files })),
  { accept: [".md", ".markdown", "text/markdown"] },
);

// THE LIMITS

/** What a new PRD reserves, in the order the note names a full one. */
const NEW_PRD_DIMENSIONS: ReadonlyArray<NewPrdDimension> = ["prds", "privatePrds"];

/** The limit a new PRD would meet: the first of its dimensions that is full, with its count. */
export const limitOf = (loaded: Loaded, plan: string) =>
  Array.findFirst(NEW_PRD_DIMENSIONS, (dimension): Option.Option<Action> =>
    Option.flatMap(Option.fromNullOr(loaded.entitlements.limits[dimension]), (allowed) => {
      const used = Option.getOrElse(Record.get(loaded.entitlements.usage, dimension), () => 0);
      return Number.isGreaterThanOrEqualTo(used, allowed)
        ? Option.some(Action.Limited({ allowed, dimension, plan, used }))
        : Option.none();
    }),
  );

/** What a limit's note says, such as `This workspace has 3 of 3 PRDs on Free.`. */
export const limitText = (limited: {
  readonly allowed: number;
  readonly dimension: NewPrdDimension;
  readonly plan: string;
  readonly used: number;
}): string =>
  `This workspace has ${limited.used} of ${limited.allowed} ${
    limited.dimension === "prds" ? "PRDs" : "private PRDs"
  } on ${String.capitalize(limited.plan)}.`;

// THE ROUTES

/** The ID at the start of a reader's `<doc>-<slug>` address. */
export const documentIdOf = (param: string): Option.Option<string> =>
  pipe(param, String.match(/^(doc_[a-z0-9]{12})(?:-.*)?$/u), Option.flatMap(Array.get(1)));

/** A PRD's reader, at the address its title makes. */
export const readerRoute = (
  workspace: string,
  document: { readonly id: string; readonly title: string },
  steps = "",
) =>
  HostedRoute.Reader({
    params: { "*": steps, document: `${document.id}-${slugOfTitle(document.title)}`, workspace },
  });

/** The route to the document a new PRD or import made. */
const routeOfNew = (document: Document) => readerRoute(document.workspaceId, document);

// THE MODEL

const hostedWith = (hosted: HostedModel, documents: DocumentsModel): HostedModel =>
  UiStruct.evolve(hosted, { documents: () => documents });

const withHosted = (model: Model, hosted: HostedModel): Model =>
  UiStruct.evolve(model, { maybeHosted: () => Option.some(hosted) });

const withDocuments = (model: Model, hosted: HostedModel, documents: DocumentsModel): Model =>
  withHosted(model, hostedWith(hosted, documents));

const withAction = (model: Model, hosted: HostedModel, action: Action): Return => ({
  model: withDocuments(model, hosted, UiStruct.evolve(hosted.documents, { action: () => action })),
});

/** The workspace the list screen is open on, when the person belongs to it. */
const workspaceScreenOf = (hosted: HostedModel) =>
  Option.flatMap(Option.liftPredicate(hosted.account, Account.guards.SignedIn), ({ me }) =>
    Option.flatMap(Option.filter(hosted.maybeRoute, HostedRoute.guards.Workspace), (route) =>
      Option.map(
        Array.findFirst(me.workspaces, (workspace) => workspace.id === route.params.workspace),
        (workspace) => ({ me, workspace }),
      ),
    ),
  );

/** What the list holds, once it has arrived for the workspace the screen is on. */
const listedOf = (hosted: HostedModel, workspace: string) =>
  Option.filter(
    Option.liftPredicate(hosted.documents.directory, Directory.guards.Listed),
    (directory) => directory.workspace === workspace,
  );

/** Whether a new request that changes the list may start: none is out. */
const isFree = (action: Action): boolean =>
  !Action.guards.Creating(action) && !(Action.guards.Renaming(action) && action.isSaving);

/** Whether a PRD is being made in `workspace`, which is the one a reply for it must name. */
const isMaking = (action: Action, workspace: string): boolean =>
  Action.guards.Creating(action) && action.workspace === workspace;

/** A list with `document` added at the top, and what it uses counted, if its title meets the filter. */
const addedTo = (loaded: Loaded, document: Document, filter: string): Loaded => ({
  documents: String.includes(String.toLowerCase(filter))(String.toLowerCase(document.title))
    ? Array.prepend(loaded.documents, document)
    : loaded.documents,
  entitlements: UiStruct.evolve(loaded.entitlements, {
    usage: (usage) =>
      Array.reduce(
        ["prds", "privatePrds"] as ReadonlyArray<NewPrdDimension>,
        usage,
        (counts, key) =>
          Record.set(
            counts,
            key,
            Number.increment(Option.getOrElse(Record.get(counts, key), () => 0)),
          ),
      ),
  }),
});

const listedDocuments = (
  hosted: HostedModel,
  workspace: string,
  loaded: Loaded,
  action: Action,
): DocumentsModel =>
  UiStruct.evolve(hosted.documents, {
    action: () => action,
    directory: () => Directory.Listed({ loaded, workspace }),
  });

const listedWith = (
  model: Model,
  hosted: HostedModel,
  workspace: string,
  loaded: Loaded,
  action: Action,
): Model => withDocuments(model, hosted, listedDocuments(hosted, workspace, loaded, action));

// ENTERING A ROUTE

/**
 * What opening `route` asks for. A workspace's list and a PRD are loaded when the route is new, or
 * when the Model does not hold what it names; opening the route the screen is already on, with its
 * data, asks for nothing. Every other route leaves the documents as they were.
 */
export const entered = (
  documents: DocumentsModel,
  account: Account,
  maybeRoute: Option.Option<HostedRoute>,
  isShown: boolean,
): { readonly commands: NonNullable<Return["commands"]>; readonly documents: DocumentsModel } => {
  const unchanged = { commands: [], documents };
  return Option.match(maybeRoute, {
    onNone: () => unchanged,
    onSome: (route) =>
      HostedRoute.match(route, {
        Agents: () => unchanged,
        Billing: () => unchanged,
        Edit: () => unchanged,
        Explore: () => unchanged,
        History: () => unchanged,
        Home: () => unchanged,
        Invite: () => unchanged,
        Members: () => unchanged,
        Reader: ({ params }) =>
          Option.match(documentIdOf(params.document), {
            // An address with no PRD in it is not found, whatever was open before.
            onNone: () =>
              isReadable(guard(route, account))
                ? {
                    commands: [],
                    documents: UiStruct.evolve(documents, {
                      opened: () =>
                        Opened.Failed({
                          document: params.document,
                          error: "That is not the address of a PRD.",
                        }),
                    }),
                  }
                : unchanged,
            onSome: (document) =>
              isReadable(guard(route, account)) &&
              (!isShown ||
                !(
                  (Opened.guards.Loading(documents.opened) ||
                    Opened.guards.Shown(documents.opened) ||
                    Opened.guards.Failed(documents.opened) ||
                    Opened.guards.Unavailable(documents.opened)) &&
                  documents.opened.document === document
                ))
                ? {
                    commands: [LoadDocument.make({ document })],
                    documents: UiStruct.evolve(documents, {
                      isConnectCopied: () => false,
                      opened: () => Opened.Loading({ document }),
                    }),
                  }
                : unchanged,
          }),
        Revision: () => unchanged,
        Shared: () => unchanged,
        Workspace: ({ params }) =>
          Guarded.guards.Allowed(guard(route, account)) &&
          (!isShown ||
            !(
              (Directory.guards.Loading(documents.directory) ||
                Directory.guards.Listed(documents.directory) ||
                Directory.guards.Failed(documents.directory)) &&
              documents.directory.workspace === params.workspace
            ))
            ? {
                commands: [LoadWorkspace.make({ filter: "", workspace: params.workspace })],
                documents: UiStruct.evolve(documents, {
                  action: () => Action.Idle(),
                  directory: () => Directory.Loading({ workspace: params.workspace }),
                  filter: () => "",
                }),
              }
            : unchanged,
      }),
  });
};

// THE MESSAGES

/** What the reader needs of a PRD that came back: its trace, and the address its title makes. */
const shownOf = (document: string, view: DocumentView) =>
  Opened.Shown({ document, trace: prdTraceOf(view.title, view.markdown), view });

/**
 * What a Message of the PRD list or the reader does. `open` opens a route as a click on it would,
 * which `update.ts` provides, so this module does not import it. A Message that no longer matches
 * what the screen holds (a late answer, a click on something no longer drawn) leaves the Model as
 * it is.
 */
export const documentsUpdated = (
  model: Model,
  hosted: HostedModel,
  message: DocumentsMessage,
  open: (model: Model, hosted: HostedModel, route: HostedRoute) => Return,
): Return => {
  const ignored: Return = { model };
  const maybeScreen = workspaceScreenOf(hosted);
  const maybeListed = Option.flatMap(maybeScreen, ({ workspace }) =>
    listedOf(hosted, workspace.id),
  );
  const { action, filter } = hosted.documents;
  return DocumentsMessage.match(message, {
    ChangedFilter: ({ query }) =>
      Option.match(maybeScreen, {
        onNone: () => ignored,
        onSome: ({ workspace }) =>
          query === filter
            ? ignored
            : {
                commands: [LoadWorkspace.make({ filter: query, workspace: workspace.id })],
                model: withDocuments(
                  model,
                  hosted,
                  UiStruct.evolve(hosted.documents, { filter: () => query }),
                ),
              },
      }),
    ChangedRename: ({ title }) =>
      Action.guards.Renaming(action) && !action.isSaving
        ? withAction(
            model,
            hosted,
            Action.Renaming({ id: action.id, isSaving: false, maybeError: Option.none(), title }),
          )
        : ignored,
    ChoseImportFiles: ({ files }) =>
      Option.match(Option.all({ file: Array.head(files), screen: maybeScreen }), {
        onNone: () => ignored,
        onSome: ({ file, screen }) =>
          isFree(action)
            ? {
                commands: [ImportDocument.make({ file, workspace: screen.workspace.id })],
                model: withAction(
                  model,
                  hosted,
                  Action.Creating({
                    label: `Importing ${file.name}...`,
                    workspace: screen.workspace.id,
                  }),
                ).model,
              }
            : ignored,
      }),
    ClickedCancelRename: () =>
      Action.guards.Renaming(action) && !action.isSaving
        ? withAction(model, hosted, Action.Idle())
        : ignored,
    ClickedCopyConnect: ({ command }) => ({
      commands: [CopyConnect.make({ command })],
      model,
    }),
    ClickedDismissNotice: () =>
      Action.guards.Limited(action) || Action.guards.Refused(action)
        ? withAction(model, hosted, Action.Idle())
        : ignored,
    CompletedCopyConnect: ({ isCopied }) => ({
      model: withDocuments(
        model,
        hosted,
        UiStruct.evolve(hosted.documents, { isConnectCopied: () => isCopied }),
      ),
    }),
    // The note opens instead of the picker when the next PRD would not fit, before anything is sent.
    ClickedImport: () =>
      Option.match(Option.all({ listed: maybeListed, screen: maybeScreen }), {
        onNone: () => ignored,
        onSome: ({ listed, screen }) =>
          isFree(action)
            ? Option.match(limitOf(listed.loaded, screen.workspace.plan), {
                onNone: () => ({
                  commands: [pickImport],
                  model: withAction(model, hosted, Action.Idle()).model,
                }),
                onSome: (limited) => withAction(model, hosted, limited),
              })
            : ignored,
      }),
    ClickedNewPrd: () =>
      Option.match(Option.all({ listed: maybeListed, screen: maybeScreen }), {
        onNone: () => ignored,
        onSome: ({ listed, screen }) =>
          isFree(action)
            ? Option.match(limitOf(listed.loaded, screen.workspace.plan), {
                onNone: () => ({
                  commands: [CreateDocument.make({ workspace: screen.workspace.id })],
                  model: withAction(
                    model,
                    hosted,
                    Action.Creating({
                      label: "Creating the PRD...",
                      workspace: screen.workspace.id,
                    }),
                  ).model,
                }),
                onSome: (limited) => withAction(model, hosted, limited),
              })
            : ignored,
      }),
    ClickedRename: ({ id }) =>
      Option.match(
        Option.flatMap(maybeListed, ({ loaded }) =>
          Array.findFirst(loaded.documents, (document) => document.id === id),
        ),
        {
          onNone: () => ignored,
          onSome: (document) =>
            isFree(action)
              ? withAction(
                  model,
                  hosted,
                  Action.Renaming({
                    id,
                    isSaving: false,
                    maybeError: Option.none(),
                    title: document.title,
                  }),
                )
              : ignored,
        },
      ),
    // The new PRD opens in the reader, which asks for its text.
    SettledCreate: ({ result, workspace: made }) =>
      isMaking(action, made)
        ? Result.match(result, {
            onFailure: (error) => withAction(model, hosted, Action.Refused({ message: error })),
            onSuccess: (document) =>
              Option.match(maybeListed, {
                onNone: () => open(model, hosted, routeOfNew(document)),
                onSome: ({ loaded, workspace }) => {
                  const next = hostedWith(
                    hosted,
                    listedDocuments(
                      hosted,
                      workspace,
                      addedTo(loaded, document, ""),
                      Action.Idle(),
                    ),
                  );
                  return open(withHosted(model, next), next, routeOfNew(document));
                },
              }),
          })
        : ignored,
    // The list shows the import at once and is asked for again, so what the server holds wins.
    SettledImport: ({ result, workspace: made }) =>
      isMaking(action, made)
        ? Result.match(result, {
            onFailure: (error) => withAction(model, hosted, Action.Refused({ message: error })),
            onSuccess: (document) => ({
              commands: [LoadWorkspace.make({ filter, workspace: made })],
              model: Option.match(maybeListed, {
                onNone: () => withAction(model, hosted, Action.Idle()).model,
                onSome: ({ loaded, workspace }) =>
                  listedWith(
                    model,
                    hosted,
                    workspace,
                    addedTo(loaded, document, filter),
                    Action.Idle(),
                  ),
              }),
            }),
          })
        : ignored,
    SettledLoadDocument: ({ document, result }) =>
      Opened.guards.Loading(hosted.documents.opened) &&
      hosted.documents.opened.document === document
        ? Result.match(result, {
            onFailure: (refused) => ({
              model: withDocuments(
                model,
                hosted,
                UiStruct.evolve(hosted.documents, {
                  // A visitor refused the PRD is told it is not available; a load that failed says why.
                  opened: () =>
                    isOpenAt(hosted.maybeRoute, hosted.account) && isDenied(refused)
                      ? Opened.Unavailable({ document })
                      : Opened.Failed({ document, error: refused.message }),
                }),
              ),
            }),
            onSuccess: (view) => {
              const maybeReader = Option.filter(hosted.maybeRoute, HostedRoute.guards.Reader);
              // A PRD that is not in the workspace the address names is not found there.
              return Option.exists(
                maybeReader,
                (route) => route.params.workspace === view.workspaceId,
              )
                ? readerOpened(model, hosted, document, view, maybeReader)
                : {
                    model: withDocuments(
                      model,
                      hosted,
                      UiStruct.evolve(hosted.documents, {
                        opened: () =>
                          Opened.Failed({ document, error: "That PRD is not in this workspace." }),
                      }),
                    ),
                  };
            },
          })
        : ignored,
    SettledLoadWorkspace: ({ filter: asked, result, workspace }) =>
      Option.match(maybeScreen, {
        onNone: () => ignored,
        onSome: (screen) =>
          screen.workspace.id === workspace && asked === filter
            ? {
                model: withDocuments(
                  model,
                  hosted,
                  UiStruct.evolve(hosted.documents, {
                    directory: () =>
                      Result.match(result, {
                        onFailure: (error) => Directory.Failed({ error, workspace }),
                        onSuccess: (loaded) => Directory.Listed({ loaded, workspace }),
                      }),
                  }),
                ),
              }
            : ignored,
      }),
    SettledRename: ({ id, result }) =>
      Action.guards.Renaming(action) && action.isSaving && action.id === id
        ? Result.match(result, {
            onFailure: (error) =>
              withAction(
                model,
                hosted,
                Action.Renaming({
                  id,
                  isSaving: false,
                  maybeError: Option.some(error),
                  title: action.title,
                }),
              ),
            onSuccess: (renamed) =>
              Option.match(maybeListed, {
                onNone: () => withAction(model, hosted, Action.Idle()),
                onSome: ({ loaded, workspace }) => ({
                  // The list changes in place and is asked for again: the filter and the order are the server's.
                  commands: [LoadWorkspace.make({ filter, workspace })],
                  model: listedWith(
                    model,
                    hosted,
                    workspace,
                    UiStruct.evolve(loaded, {
                      documents: Array.map((document) =>
                        document.id === renamed.id ? renamed : document,
                      ),
                    }),
                    Action.Idle(),
                  ),
                }),
              }),
          })
        : ignored,
    SubmittedRename: () =>
      Action.guards.Renaming(action) &&
      !action.isSaving &&
      String.isNonEmpty(String.trim(action.title))
        ? {
            commands: [RenameDocument.make({ id: action.id, title: String.trim(action.title) })],
            model: withAction(
              model,
              hosted,
              Action.Renaming({
                id: action.id,
                isSaving: true,
                maybeError: Option.none(),
                title: action.title,
              }),
            ).model,
          }
        : ignored,
  });
};

/**
 * The PRD arrived: the reader shows it. A `<doc>-<slug>` address whose slug is not the title's is
 * replaced with the one that is, so an old address of a renamed PRD still opens it.
 */
const readerOpened = (
  model: Model,
  hosted: HostedModel,
  document: string,
  view: DocumentView,
  maybeReader: Option.Option<Extract<HostedRoute, { readonly _tag: "Reader" }>>,
): Return => {
  const canonical = readerRoute(
    view.workspaceId,
    view,
    Option.getOrElse(
      Option.map(maybeReader, (route) => route.params["*"]),
      () => "",
    ),
  );
  const isCanonical = Option.exists(
    maybeReader,
    (route) => route.params.document === canonical.params.document,
  );
  const shown = UiStruct.evolve(hosted, {
    documents: (documents) => UiStruct.evolve(documents, { opened: () => shownOf(document, view) }),
    maybeRoute: (route) => (isCanonical ? route : Option.some<HostedRoute>(canonical)),
  });
  return {
    commands: isCanonical ? [] : [ReplaceUrl.make({ path: pathOfRoute(canonical) })],
    model: UiStruct.evolve(model, { maybeHosted: () => Option.some(shown) }),
  };
};

/** Whether the person may rename a PRD: its members' access is edit, or they manage the workspace. */
export const canRename = (document: Document, role: Me["workspaces"][number]["role"]): boolean =>
  atLeast(document.memberAccess, "edit") || role !== "member";
