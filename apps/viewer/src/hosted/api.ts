import {
  CreateDocumentInput,
  RenameDocumentInput,
  Document,
  DocumentView,
  Entitlements,
  GateApproval,
  Invitation,
  Me,
  MyWorkspace,
  NewWorkspace,
  PlanViewRecord,
  Revision,
  RevisionBody,
  RevisionId,
  RevisionKind,
  Anchor,
  CommentCreate,
  CommentEdit,
  SaveInput,
  StaleComment,
  StaleRevision,
  StartThread,
  ThreadView,
  Comment,
  randomId,
  WaysIn,
  type Access,
  type MemberAccess,
} from "@prddd/contract/hosted";
import { HtmlFiles } from "@effect/ui/html";
import { Effect, Number, Option, Schema, String, Struct, identity } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";

import { CommentFailure } from "./discussion.ts";
import { Backlink, ResolvedLink } from "./docLinks.ts";
import { CheckoutBody, PAID_PLAN, RedirectReply } from "./billing.ts";
import { SaveFailure } from "./editorModel.ts";
import { RoomState } from "./liveModel.ts";
import { Identity, Provider, type Way } from "./model.ts";
import {
  AgentsReply,
  CreatedAgent,
  InvitationOffer,
  InvitationReply,
  InviteBody,
  MemberReply,
  MembersReply,
  NewAgentBody,
  RoleBody,
  type AgentAction,
  type InviteRole,
  type Rejection,
  type RoleName,
} from "./settings.ts";
import {
  AccessReply,
  GrantBody,
  GuestBody,
  MemberAccessBody,
  VisibilityBody,
  type GuestAccess,
} from "./sharing.ts";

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
export const LAST_WORKSPACE_KEY = "prddd.lastWorkspace";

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
 * `PRDDD_AUTH` to a person who has not signed in, in the order the screen lists them. A way the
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
    HttpClientRequest.schemaBodyJson(CreateDocumentInput)(
      Struct.assign(draft, { clientId: randomId("cl") }),
    ),
    Effect.mapError(messageOf),
  );
  return yield* answeredAs(Document)(request);
});

/** `PATCH /api/documents/:id`: renames the PRD in the directory; its markdown is not touched. */
export const renameDocument = Effect.fn("renameDocument")(function* (id: string, title: string) {
  const request = yield* HttpClientRequest.patch(`/api/documents/${id}`).pipe(
    HttpClientRequest.schemaBodyJson(RenameDocumentInput)({ title }),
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

const PlanReply = Schema.Struct({ record: PlanViewRecord });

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

// WORKSPACE SETTINGS (spec.hosted-launch.workspace-settings)
//
// The routes of `spec.hosted-launch.members-and-invitations` and
// `spec.hosted-launch.agent-credentials-and-gate-approvals`. A refusal keeps its status, so the
// screen can tell a guest's `404` ("Not available") from the rest, and its message, which the
// screen shows in the API's own words.

const rejectedWith = (message: string, status: number): Rejection => ({ message, status });

/** What a refusing reply says, with its status. */
const rejectionOf = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(reasonOf(response), (reason) =>
    Effect.fail(rejectedWith(reason, response.status)),
  );

/** The reply of a settings request: its JSON body decoded as `schema`, or the refusal. */
const answeredOrRejected =
  <S extends Schema.Constraint & { readonly DecodingServices: never }>(schema: S) =>
  (request: HttpClientRequest.HttpClientRequest) =>
    HttpClient.execute(request).pipe(
      Effect.mapError((error) => rejectedWith(messageOf(error), NO_RESPONSE)),
      Effect.flatMap((response) =>
        isRefusal(response)
          ? rejectionOf(response)
          : response.json.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(schema)),
              Effect.mapError((error) => rejectedWith(messageOf(error), response.status)),
            ),
      ),
    );

/** A settings request whose reply has nothing to read: done, or the refusal. */
const doneOrRejected = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.mapError((error) => rejectedWith(messageOf(error), NO_RESPONSE)),
    Effect.flatMap((response) => (isRefusal(response) ? rejectionOf(response) : Effect.void)),
  );

const FORBIDDEN = 403;

/**
 * Whether the API refused the caller what it asked for: a `404`, which a reader who may not see a
 * PRD gets like one that does not exist, or a `403`. A request with no response, or a server
 * error, is not a refusal.
 */
export const isDenied = (refused: Rejection): boolean =>
  refused.status === NOT_FOUND || refused.status === FORBIDDEN;

/**
 * `GET /api/documents/:id`: the PRD's markdown, the caller's access and whether a plan exists, or
 * the refusal with its status, so the reader can tell a PRD it may not read from a load that failed.
 */
export const fetchDocument = (id: string) =>
  answeredOrRejected(DocumentView)(HttpClientRequest.get(`/api/documents/${id}`));

/** A request with `body` encoded as `schema`, as JSON; a body the contract refuses is not sent. */
const withBody = <S extends Schema.Constraint & { readonly EncodingServices: never }>(
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
  body: S["Type"],
) =>
  HttpClientRequest.schemaBodyJson(schema)(body)(request).pipe(
    Effect.mapError((error) => rejectedWith(messageOf(error), NO_RESPONSE)),
  );

const memberPath = (workspace: string, userId: string) =>
  `/api/workspaces/${workspace}/members/${encodeURIComponent(userId)}`;

/** `GET /api/workspaces/:id/members`: the members with their roles, and for managers the invitations. */
export const fetchMembers = (workspace: string) =>
  answeredOrRejected(MembersReply)(HttpClientRequest.get(`/api/workspaces/${workspace}/members`));

/** `POST /api/workspaces/:id/invitations`: an invitation by email, with a role of member or admin. */
export const inviteMember = Effect.fn("inviteMember")(function* (
  workspace: string,
  email: string,
  role: InviteRole,
) {
  const request = yield* withBody(
    HttpClientRequest.post(`/api/workspaces/${workspace}/invitations`),
    InviteBody,
    { email, role },
  );
  return yield* answeredOrRejected(InvitationReply)(request);
});

/** `DELETE /api/workspaces/:id/invitations/:inv`: revokes a pending invitation. */
export const revokeInvitation = (workspace: string, invitation: string) =>
  doneOrRejected(
    HttpClientRequest.delete(`/api/workspaces/${workspace}/invitations/${invitation}`),
  );

/** `PATCH /api/workspaces/:id/members/:user`: changes a member's role. */
export const changeMemberRole = Effect.fn("changeMemberRole")(function* (
  workspace: string,
  userId: string,
  role: RoleName,
) {
  const request = yield* withBody(
    HttpClientRequest.patch(memberPath(workspace, userId)),
    RoleBody,
    { role },
  );
  return yield* answeredOrRejected(MemberReply)(request);
});

/** `DELETE /api/workspaces/:id/members/:user`: removes a member and everything they were given. */
export const removeMember = (workspace: string, userId: string) =>
  doneOrRejected(HttpClientRequest.delete(memberPath(workspace, userId)));

/** `GET /api/workspaces/:id/agents`: the caller's agents, or every agent for an admin or owner. */
export const fetchAgents = (workspace: string) =>
  answeredOrRejected(AgentsReply)(HttpClientRequest.get(`/api/workspaces/${workspace}/agents`));

/** `POST /api/workspaces/:id/agents`: an agent named `name` that may do `actions` on `documents`; its token comes back once. */
export const createAgent = Effect.fn("createAgent")(function* (
  workspace: string,
  draft: {
    readonly actions: ReadonlyArray<AgentAction>;
    readonly documents: ReadonlyArray<string>;
    readonly name: string;
  },
) {
  // The contract's scope names its PRDs by ID and holds at least one of each; a draft that does not is refused here.
  const body = yield* Schema.decodeUnknownEffect(NewAgentBody)({
    name: draft.name,
    scope: { actions: draft.actions, documents: draft.documents },
  }).pipe(Effect.mapError((error) => rejectedWith(messageOf(error), NO_RESPONSE)));
  const request = yield* withBody(
    HttpClientRequest.post(`/api/workspaces/${workspace}/agents`),
    NewAgentBody,
    body,
  );
  return yield* answeredOrRejected(CreatedAgent)(request);
});

/** `DELETE /api/workspaces/:id/agents/:agent`: revokes an agent's credential. */
export const revokeAgent = (workspace: string, agent: string) =>
  doneOrRejected(HttpClientRequest.delete(`/api/workspaces/${workspace}/agents/${agent}`));

/** `GET /api/invitations/:token`: what an invitation grants, before it is accepted. */
export const fetchInvitation = (token: string) =>
  answeredOrRejected(InvitationOffer)(
    HttpClientRequest.get(`/api/invitations/${encodeURIComponent(token)}`),
  );

/** `POST /api/invitations/:token/accept`: joins the person who is signed in, if the invitation is theirs. */
export const acceptInvitation = (token: string) =>
  doneOrRejected(HttpClientRequest.post(`/api/invitations/${encodeURIComponent(token)}/accept`));

// THE SHARING DIALOG (spec.hosted-launch.sharing-dialog)
//
// The routes of `spec.hosted-launch.members-and-invitations` for a PRD's guests and grants, and
// `PATCH /api/documents/:id/visibility` of `spec.hosted-launch.visibility`. The spec gives no reply
// shape for the invitation, which is read as the `Invitation` it made, and none for the others,
// whose bodies the viewer does not read.

const documentPath = (document: string) => `/api/documents/${document}`;

const grantPath = (document: string, userId: string) =>
  `${documentPath(document)}/grants/${encodeURIComponent(userId)}`;

/** `GET /api/documents/:id/access`: who has access to the PRD, and why. For people who can manage it. */
export const fetchAccess = (document: string) =>
  answeredOrRejected(AccessReply)(HttpClientRequest.get(`${documentPath(document)}/access`));

/** `POST /api/documents/:id/invitations`: an invitation to read or comment, by email. */
export const inviteGuest = Effect.fn("inviteGuest")(function* (
  document: string,
  email: string,
  access: GuestAccess,
) {
  const request = yield* withBody(
    HttpClientRequest.post(`${documentPath(document)}/invitations`),
    GuestBody,
    { access, email },
  );
  return yield* answeredOrRejected(Invitation)(request);
});

/** `PUT /api/documents/:id/member-access`: what every workspace member has on the PRD. */
export const setMemberAccess = Effect.fn("setMemberAccess")(function* (
  document: string,
  memberAccess: MemberAccess,
) {
  const request = yield* withBody(
    HttpClientRequest.put(`${documentPath(document)}/member-access`),
    MemberAccessBody,
    { memberAccess },
  );
  return yield* doneOrRejected(request);
});

/** `PUT /api/documents/:id/grants/:user`: a member's or guest's own level on the PRD. */
export const setGrant = Effect.fn("setGrant")(function* (
  document: string,
  userId: string,
  access: Access,
) {
  const request = yield* withBody(HttpClientRequest.put(grantPath(document, userId)), GrantBody, {
    access,
  });
  return yield* doneOrRejected(request);
});

/** `DELETE /api/documents/:id/grants/:user`: takes a grant away. */
export const removeGrant = (document: string, userId: string) =>
  doneOrRejected(HttpClientRequest.delete(grantPath(document, userId)));

/**
 * `PATCH /api/documents/:id/visibility` to public. It says `acknowledged: true`, which only the
 * dialog's second step may send, so this is the one function that does.
 */
export const makePublic = Effect.fn("makePublic")(function* (document: string) {
  const request = yield* withBody(
    HttpClientRequest.patch(`${documentPath(document)}/visibility`),
    VisibilityBody,
    { acknowledged: true, visibility: "public" },
  );
  return yield* doneOrRejected(request);
});

/** `PATCH /api/documents/:id/visibility` to private. */
export const makePrivate = Effect.fn("makePrivate")(function* (document: string) {
  const request = yield* withBody(
    HttpClientRequest.patch(`${documentPath(document)}/visibility`),
    VisibilityBody,
    { visibility: "private" },
  );
  return yield* doneOrRejected(request);
});

// BILLING (spec.hosted-launch.billing)
//
// The routes of the billing section. A refusal keeps its status, so the page can tell a person
// outside the workspace (`404`) from the rest.

/** `GET /api/workspaces/:id/entitlements` for the billing page: the plan and what it uses, or the refusal with its status. */
export const fetchStanding = (workspace: string) =>
  answeredOrRejected(Entitlements)(
    HttpClientRequest.get(`/api/workspaces/${workspace}/entitlements`),
  );

/** `POST /api/workspaces/:id/billing/checkout`: the address of a Checkout Session for `seats` seats of the paid plan. */
export const startCheckout = Effect.fn("startCheckout")(function* (
  workspace: string,
  seats: number,
) {
  const request = yield* withBody(
    HttpClientRequest.post(`/api/workspaces/${workspace}/billing/checkout`),
    CheckoutBody,
    { plan: PAID_PLAN, seats },
  );
  return yield* answeredOrRejected(RedirectReply)(request).pipe(Effect.map(Struct.get("url")));
});

/** `POST /api/workspaces/:id/billing/portal`: the address of the Customer Portal, for payment methods, seats, invoices and cancellation. */
export const openPortal = (workspace: string) =>
  answeredOrRejected(RedirectReply)(
    HttpClientRequest.post(`/api/workspaces/${workspace}/billing/portal`),
  ).pipe(Effect.map(Struct.get("url")));

// REVISIONS

/** `GET /api/documents/:id/revisions/:rev`: one revision of a document, with its markdown. */
export const fetchRevision = (document: string, revision: string) =>
  answeredAs(RevisionBody)(
    HttpClientRequest.get(`/api/documents/${document}/revisions/${revision}`),
  );

/**
 * What a refused save says: the current revision when someone else's save came first (a
 * `stale-revision`), else the reason it gave, else its status.
 */
const saveFailureOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.orElseSucceed((): unknown => null),
    Effect.map((body) =>
      Option.match(Schema.decodeUnknownOption(StaleRevision)(body), {
        onNone: () =>
          SaveFailure.Refused({
            message: Option.match(Schema.decodeUnknownOption(ErrorBody)(body), {
              onNone: () => `HTTP ${response.status}`,
              onSome: messageOf,
            }),
          }),
        onSome: ({ current, message }) =>
          current === null ? SaveFailure.Refused({ message }) : SaveFailure.Stale({ current }),
      }),
    ),
  );

const refused = (error: { readonly message: string }) =>
  SaveFailure.Refused({ message: error.message });

/**
 * `POST /api/documents/:id/revisions`: saves `markdown` as the next revision of `kind`, on top of
 * `base`. A fresh `clientId` goes with each call, so a retry of this one makes no second revision.
 * It fails with `SaveFailure.Stale` when `base` is no longer the current revision, which carries the
 * current one, and with `SaveFailure.Refused` for anything else that went wrong.
 */
export const saveRevision = Effect.fn("saveRevision")(function* (
  document: string,
  input: { readonly base: string; readonly kind: RevisionKind; readonly markdown: string },
) {
  const save = yield* Schema.decodeUnknownEffect(SaveInput)(
    Struct.assign(input, { clientId: randomId("cl") }),
  ).pipe(Effect.mapError(refused));
  const request = yield* HttpClientRequest.post(`/api/documents/${document}/revisions`).pipe(
    HttpClientRequest.schemaBodyJson(SaveInput)(save),
    Effect.mapError(refused),
  );
  const response = yield* HttpClient.execute(request).pipe(Effect.mapError(refused));
  return yield* isRefusal(response)
    ? Effect.flatMap(saveFailureOf(response), Effect.fail)
    : response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(RevisionBody)),
        Effect.mapError(refused),
      );
});

const RestoreBody = Schema.Struct({
  base: RevisionId,
  clientId: Schema.NonEmptyString,
  revision: RevisionId,
});

/**
 * `POST /api/documents/:id/restore`: saves the text of `revision` as the next revision of its kind,
 * on top of `base`, the one the person saw as current. The spec's `restore` takes `revision`, `base`
 * and `clientId`, so the body names those. It fails as `saveRevision` does: `SaveFailure.Stale`
 * with the current revision when `base` is no longer current, else `SaveFailure.Refused`.
 */
export const restoreRevision = Effect.fn("restoreRevision")(function* (
  document: string,
  input: { readonly base: string; readonly revision: string },
) {
  const body = yield* Schema.decodeUnknownEffect(RestoreBody)(
    Struct.assign(input, { clientId: randomId("cl") }),
  ).pipe(Effect.mapError(refused));
  const request = yield* HttpClientRequest.post(`/api/documents/${document}/restore`).pipe(
    HttpClientRequest.schemaBodyJson(RestoreBody)(body),
    Effect.mapError(refused),
  );
  const response = yield* HttpClient.execute(request).pipe(Effect.mapError(refused));
  return yield* isRefusal(response)
    ? Effect.flatMap(saveFailureOf(response), Effect.fail)
    : response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(RevisionBody)),
        Effect.mapError(refused),
      );
});

// THE ROOM

/**
 * `GET /api/documents/:id/state`: what the document's room holds, which a client fetches each
 * time its socket opens (`spec.hosted-launch.room`). Only the fields the screens read are decoded.
 */
export const fetchRoomState = (document: string) =>
  answeredAs(RoomState)(HttpClientRequest.get(`/api/documents/${document}/state`));

// THE DISCUSSION (spec.hosted-launch.comments-in-the-reader)
//
// The routes of `spec.hosted-launch.discussion`. A write that fails is a `CommentFailure`: the
// current comment when someone edited it first (`stale-comment`), else the reason.

/** `GET /api/documents/:id/threads`: every thread of the PRD, open and resolved. */
export const fetchThreads = (document: string) =>
  answeredAs(Schema.Array(ThreadView))(HttpClientRequest.get(`${documentPath(document)}/threads`));

const refusedComment = (error: { readonly message: string }) =>
  CommentFailure.Refused({ message: error.message });

/** What a refused write says: the current comment of a `stale-comment`, else the reason it gave, else its status. */
const commentFailureOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.orElseSucceed((): unknown => null),
    Effect.map((body) =>
      Option.match(Schema.decodeUnknownOption(StaleComment)(body), {
        onNone: () =>
          CommentFailure.Refused({
            message: Option.match(Schema.decodeUnknownOption(ErrorBody)(body), {
              onNone: () => `HTTP ${response.status}`,
              onSome: messageOf,
            }),
          }),
        onSome: ({ current }) => CommentFailure.Stale({ current }),
      }),
    ),
  );

/** The reply of a write: its JSON body decoded as `schema`, or the `CommentFailure`. */
const writtenAs =
  <S extends Schema.Constraint & { readonly DecodingServices: never }>(schema: S) =>
  (request: HttpClientRequest.HttpClientRequest) =>
    HttpClient.execute(request).pipe(
      Effect.mapError(refusedComment),
      Effect.flatMap((response) =>
        isRefusal(response)
          ? Effect.flatMap(commentFailureOf(response), Effect.fail)
          : response.json.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(schema)),
              Effect.mapError(refusedComment),
            ),
      ),
    );

/** A request with `body` encoded as `schema`, as JSON; a body the contract refuses is not sent. */
const commentBody = <S extends Schema.Constraint & { readonly EncodingServices: never }>(
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
  body: S["Type"],
) => HttpClientRequest.schemaBodyJson(schema)(body)(request).pipe(Effect.mapError(refusedComment));

/** What a reply sends: the comment's text, and a client ID that makes a retry of the call harmless. */
const ReplyBody = CommentCreate.pipe(Schema.fieldsAssign({ clientId: Schema.NonEmptyString }));

/**
 * `POST /api/documents/:id/threads`: a new thread whose first comment is `body`. The room answers a
 * `clientId` it has written with what it wrote then, so a send again with the same key makes no
 * second thread.
 */
export const startThread = Effect.fn("startThread")(function* (
  document: string,
  input: { readonly anchor: Anchor; readonly body: string; readonly clientId: string },
) {
  const request = yield* commentBody(
    HttpClientRequest.post(`${documentPath(document)}/threads`),
    StartThread,
    input,
  );
  return yield* writtenAs(Comment)(request);
});

/** `POST /api/documents/:id/threads/:root/replies`: a reply, which a send with the same `clientId` does not repeat. */
export const replyToThread = Effect.fn("replyToThread")(function* (
  document: string,
  root: string,
  input: { readonly body: string; readonly clientId: string },
) {
  const request = yield* commentBody(
    HttpClientRequest.post(`${documentPath(document)}/threads/${root}/replies`),
    ReplyBody,
    input,
  );
  return yield* writtenAs(Comment)(request);
});

/** `PATCH /api/documents/:id/comments/:note`: the new text, based on `version`; a later one is a `stale-comment`. */
export const editComment = Effect.fn("editComment")(function* (
  document: string,
  note: string,
  edit: { readonly body: string; readonly version: number },
) {
  const request = yield* commentBody(
    HttpClientRequest.patch(`${documentPath(document)}/comments/${note}`),
    CommentEdit,
    edit,
  );
  return yield* writtenAs(Comment)(request);
});

/** `POST /api/documents/:id/threads/:root/resolve` or `/reopen`: the thread as it is now. */
export const setThreadResolved = (document: string, root: string, isResolved: boolean) =>
  writtenAs(ThreadView)(
    HttpClientRequest.post(
      `${documentPath(document)}/threads/${root}/${isResolved ? "resolve" : "reopen"}`,
    ),
  );
