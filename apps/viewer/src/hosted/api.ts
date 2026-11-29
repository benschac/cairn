import {
  Document,
  DocumentView,
  Entitlements,
  GateApproval,
  Me,
  MyWorkspace,
  NewWorkspace,
  PlanRecord,
  Revision,
  randomId,
  WaysIn,
  type RevisionKind,
} from "@cairn/contract/hosted";
import { HtmlFiles } from "@effect/ui/html";
import { Effect, Number, Option, Schema, String, Struct, identity } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";

import { Backlink, ResolvedLink } from "./docLinks.ts";
import { Identity, Provider, type Way } from "./model.ts";

// The hosted build's calls to its Worker: `GET /api/me`, `GET /api/sign-in-ways` and `POST /api/workspaces` of
// the hosted contract, and the two sign-in routes of Better Auth, which the Worker mounts under `/api/auth/`
// (spec.hosted-launch.accounts-and-workspaces). Each takes the `HttpClient` it runs on.

/** The status from which a response is a refusal. */
const FIRST_ERROR_STATUS = 400;

/** The status of `GET /api/me` for a request with no session: the person is signed out, nothing failed. */
const UNAUTHORIZED = 401;

/** The status Better Auth answers for a way in the operator has not turned on. */
export const NOT_FOUND = 404;

/** The status of a request that got no response at all. */
const NO_RESPONSE = 0;

/** Where the viewer keeps the workspace a person last opened, for the redirect from `/`. */
export const LAST_WORKSPACE_KEY = "cairn.lastWorkspace";

const isRefusal = (response: HttpClientResponse.HttpClientResponse): boolean =>
  Number.isGreaterThanOrEqualTo(response.status, FIRST_ERROR_STATUS);

/** The reply to a sign-in request that did not go through: its status and the reason it gave. */
export class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()(
  "Refused",
  {
    message: Schema.String,
    status: Schema.Int,
  },
) {}

/** The sentence the viewer shows for a hosted load that did not arrive. */
const hostedFailure = (reason: string) => `The workspace did not load: ${reason}`;

const ErrorBody = Schema.Struct({ message: Schema.String });

/**
 * What a refusing reply says: the `message` of its JSON body, which the hosted API's errors and
 * Better Auth's both carry, else its status.
 */
const reasonOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ErrorBody)),
    Effect.map(({ message }) => message),
    Effect.orElseSucceed(() => `HTTP ${response.status}`),
  );

const messageOf = (error: { readonly message: string }): string => error.message;

// WHICH WAYS ARE ON

/**
 * The ways the sign-in screen offers: `GET /api/sign-in-ways`, which the Worker answers from
 * `CAIRN_AUTH` to a person who has not signed in, in the order the screen lists them. A way the
 * server then refuses (`404`) is still taken off the screen (see `update.ts`). When the ways cannot
 * be loaded (no answer, an error status or a body that is not `WaysIn`) this fails with the
 * sentence the viewer shows, and the screen offers no way: it never shows one that may be off.
 */
export const waysIn: Effect.Effect<
  ReadonlyArray<Way>,
  string,
  HttpClient.HttpClient
> = HttpClient.get("/api/sign-in-ways").pipe(
  Effect.mapError((error) => hostedFailure(error.message)),
  Effect.flatMap((response) =>
    isRefusal(response)
      ? Effect.fail(hostedFailure(`HTTP ${response.status}`))
      : response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(WaysIn)),
          Effect.mapError((error) => hostedFailure(messageOf(error))),
        ),
  ),
  Effect.map(({ ways }) => ways),
);

// WHO IS SIGNED IN

/** The workspace the person last opened, if the browser remembers one. */
const lastWorkspace: Effect.Effect<Option.Option<string>> = Effect.try(() =>
  Option.fromNullOr(localStorage.getItem(LAST_WORKSPACE_KEY)),
).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/** Remembers the workspace a person opened; a browser that will not keep it is left alone. */
export const rememberWorkspace = (id: string): Effect.Effect<void> =>
  Effect.try(() => localStorage.setItem(LAST_WORKSPACE_KEY, id)).pipe(Effect.ignore);

/**
 * The hosted build's first load: ask `GET /api/me` who is signed in and decode the answer as the
 * contract's `Me`. A `401` is a person who has not signed in, so it loads the sign-in screen's
 * ways (`waysIn`). A network failure, any other error status or a body that is not a `Me` fails with the
 * sentence the viewer shows.
 */
export const fetchIdentity = Effect.fn("fetchIdentity")(function* () {
  const response = yield* HttpClient.get("/api/me").pipe(
    Effect.mapError((error) => hostedFailure(error.message)),
  );
  return yield* response.status === UNAUTHORIZED
    ? Effect.map(waysIn, (ways) => Identity.SignedOut({ ways }))
    : isRefusal(response)
      ? Effect.fail(hostedFailure(`HTTP ${response.status}`))
      : response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Me)),
          Effect.mapError((error) => hostedFailure(messageOf(error))),
          Effect.zipWith(lastWorkspace, (me, maybeLast) => Identity.SignedIn({ maybeLast, me })),
        );
});

// WORKSPACES

/** `POST /api/workspaces`: a team workspace named `name`, with the caller as its owner. */
export const createWorkspace = Effect.fn("createWorkspace")(function* (name: string) {
  // A name the contract refuses is not sent: the sentence says why.
  const body = yield* Schema.encodeEffect(NewWorkspace)({ name }).pipe(Effect.mapError(messageOf));
  const request = yield* HttpClientRequest.post("/api/workspaces").pipe(
    HttpClientRequest.bodyJson(body),
    Effect.mapError(messageOf),
  );
  const response = yield* HttpClient.execute(request).pipe(Effect.mapError(messageOf));
  return yield* isRefusal(response)
    ? Effect.flatMap(reasonOf(response), Effect.fail)
    : response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(MyWorkspace)),
        Effect.mapError(messageOf),
      );
});

// SIGNING IN

const ProviderBody = Schema.Struct({
  callbackURL: Schema.String,
  disableRedirect: Schema.Boolean,
  errorCallbackURL: Schema.String,
  provider: Provider,
});

const ProviderReply = Schema.Struct({ url: Schema.String });

const MagicLinkBody = Schema.Struct({ callbackURL: Schema.String, email: Schema.String });

const refusedWith = (message: string, status: number) => new Refused({ message, status });

/** Better Auth's `POST` to `path`, with `body`, as its reply or the reason it gave none. */
const postAuth = <S extends Schema.Constraint>(path: string, body: S, value: S["Type"]) =>
  HttpClientRequest.post(path).pipe(
    HttpClientRequest.schemaBodyJson(body)(value),
    Effect.flatMap(HttpClient.execute),
    Effect.mapError((error) => refusedWith(messageOf(error), NO_RESPONSE)),
    Effect.filterOrElse(
      (response) => !isRefusal(response),
      (response) =>
        Effect.flatMap(reasonOf(response), (reason) =>
          Effect.fail(refusedWith(reason, response.status)),
        ),
    ),
  );

/**
 * `POST /api/auth/sign-in/social`: where to send the person to sign in with `provider`. Better
 * Auth redirects the browser itself unless told not to, and a `fetch` would follow that redirect
 * across origins, so the request sets `disableRedirect` and the viewer takes the address from the
 * reply. `callbackURL` is where the provider's page sends the person back to, and `errorCallbackURL` where
 * it sends them when they cancel or the provider refuses: without it Better Auth shows its own error page.
 */
export const signInWithProvider = (provider: Provider, callbackURL: string) =>
  postAuth("/api/auth/sign-in/social", ProviderBody, {
    callbackURL,
    disableRedirect: true,
    errorCallbackURL: callbackURL,
    provider,
  }).pipe(
    Effect.flatMap((response) =>
      response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ProviderReply)),
        Effect.mapError((error) => refusedWith(messageOf(error), response.status)),
      ),
    ),
    Effect.map(({ url }) => url),
  );

/**
 * `POST /api/auth/sign-in/magic-link`: emails `email` a link that signs the person in once, for five
 * minutes, and sends them to `callbackURL`.
 */
export const requestMagicLink = (email: string, callbackURL: string) =>
  Effect.asVoid(postAuth("/api/auth/sign-in/magic-link", MagicLinkBody, { callbackURL, email }));

// DOCUMENTS

/** What the hosted API accepts as an import: at most 5 MiB (`spec.hosted-launch.document-directory`). */
export const IMPORT_LIMIT = 5 * 1024 * 1024;

/** The reply of a request that arrived: its JSON body decoded as `schema`, or the reason it refused. */
const answeredAs =
  <S extends Schema.Constraint & { readonly DecodingServices: never }>(schema: S) =>
  (request: HttpClientRequest.HttpClientRequest) =>
    HttpClient.execute(request).pipe(
      Effect.mapError(messageOf),
      Effect.flatMap((response) =>
        isRefusal(response)
          ? Effect.flatMap(reasonOf(response), Effect.fail)
          : response.json.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(schema)),
              Effect.mapError(messageOf),
            ),
      ),
    );

const NewDocumentBody = Schema.Struct({
  clientId: Schema.NonEmptyString,
  markdown: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
});

const RenameBody = Schema.Struct({ title: Document.fields.title });

/**
 * `GET /api/workspaces/:id/documents`: the workspace's documents, newest change first, whose title
 * holds `filter` when it is not empty.
 */
export const fetchDocuments = (workspace: string, filter: string) =>
  answeredAs(Schema.Array(Document))(
    HttpClientRequest.get(`/api/workspaces/${workspace}/documents`).pipe(
      String.isNonEmpty(filter) ? HttpClientRequest.setUrlParam("q", filter) : identity,
    ),
  );

/** `GET /api/workspaces/:id/entitlements`: what the workspace's plan allows and what it uses. */
export const fetchEntitlements = (workspace: string) =>
  answeredAs(Entitlements)(HttpClientRequest.get(`/api/workspaces/${workspace}/entitlements`));

/** `GET /api/documents/:id`: the PRD's markdown, the caller's access and whether a plan exists. */
export const fetchDocument = (id: string) =>
  answeredAs(DocumentView)(HttpClientRequest.get(`/api/documents/${id}`));

/**
 * `POST /api/workspaces/:id/documents`: a new private PRD. With no `markdown` its first revision is
 * its title as a heading; with no `title` the server takes the import's first heading. A fresh
 * `clientId` goes with each request, so a retry of this one makes no second document.
 */
export const createDocument = Effect.fn("createDocument")(function* (
  workspace: string,
  draft: { readonly markdown?: string; readonly title?: string },
) {
  const request = yield* HttpClientRequest.post(`/api/workspaces/${workspace}/documents`).pipe(
    HttpClientRequest.schemaBodyJson(NewDocumentBody)(
      Struct.assign(draft, { clientId: randomId("cl") }),
    ),
    Effect.mapError(messageOf),
  );
  return yield* answeredAs(Document)(request);
});

/** `PATCH /api/documents/:id`: renames the PRD in the directory; its markdown is not touched. */
export const renameDocument = Effect.fn("renameDocument")(function* (id: string, title: string) {
  const request = yield* HttpClientRequest.patch(`/api/documents/${id}`).pipe(
    HttpClientRequest.schemaBodyJson(RenameBody)({ title }),
    Effect.mapError(messageOf),
  );
  return yield* answeredAs(Document)(request);
});

/**
 * Reads a chosen file in the browser and sends it as a new PRD through `createDocument`. It has to
 * be UTF-8 and at most 5 MiB; a file that is not is refused here, before any request.
 */
export const importMarkdown = Effect.fn("importMarkdown")(function* (
  workspace: string,
  file: File,
) {
  yield* Number.isGreaterThan(file.size, IMPORT_LIMIT)
    ? Effect.fail(`${file.name} is larger than 5 MiB.`)
    : Effect.void;
  const bytes = yield* HtmlFiles.readAsBytes(file).pipe(
    Effect.mapError(() => `${file.name} could not be read.`),
  );
  const markdown = yield* Effect.try({
    catch: () => `${file.name} is not UTF-8 text.`,
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  });
  return yield* createDocument(workspace, { markdown });
});

// PLAN SOURCE

const PlanReply = Schema.Struct({ record: PlanRecord });

const ApprovalsReply = Schema.Struct({ approvals: Schema.Array(GateApproval) });

/**
 * `GET /api/documents/:id/plan`: the latest plan record, which says which PRD revision the plan was
 * made from (`spec.hosted-launch.plan-source`). The reply also holds the latest snapshot, which
 * this screen does not read, so it is not decoded.
 */
export const fetchPlanRecord = (id: string) =>
  answeredAs(PlanReply)(HttpClientRequest.get(`/api/documents/${id}/plan`)).pipe(
    Effect.map(({ record }) => record),
  );

/** `GET /api/documents/:id/state`: the latest approvals the room holds, the one part of its state this screen reads. */
export const fetchApprovals = (id: string) =>
  answeredAs(ApprovalsReply)(HttpClientRequest.get(`/api/documents/${id}/state`)).pipe(
    Effect.map(({ approvals }) => approvals),
  );

/** `GET /api/documents/:id/revisions?kind=...`: the revisions of one kind, newest first. */
export const fetchRevisions = (id: string, kind: RevisionKind) =>
  answeredAs(Schema.Array(Revision))(
    HttpClientRequest.get(`/api/documents/${id}/revisions`).pipe(
      HttpClientRequest.setUrlParam("kind", kind),
    ),
  );

// LINKS BETWEEN PRDS

/** `GET /api/documents/:id/links`: what each `doc:` link of the PRD resolves to for the caller. */
export const fetchDocLinks = (id: string) =>
  answeredAs(Schema.Array(ResolvedLink))(HttpClientRequest.get(`/api/documents/${id}/links`));

/** `GET /api/documents/:id/backlinks`: the PRDs the caller can read that link to this one. */
export const fetchBacklinks = (id: string) =>
  answeredAs(Schema.Array(Backlink))(HttpClientRequest.get(`/api/documents/${id}/backlinks`));
