import { ProgressEvent } from "./room.ts";
import { NoteId } from "../link.ts";
import { Anchor, Comment, CommentCreate, CommentEdit, ThreadView } from "./discussion.ts";
import { StaleComment } from "./errors.ts";
import { PlanUpload } from "./plan-upload.ts";
import { TaskId } from "../ids.ts";
import { Conflict } from "./errors.ts";
import { GateApproval, PlanRecord, PlanViewRecord } from "./plan.ts";
import { Agent, AgentScope } from "./access.ts";
import { AgentId, EventId } from "./ids.ts";
import {
  AccessReply,
  MembersReply,
  InvitationOffer,
  InviteRole,
  GuestAccess,
} from "./members-api.ts";
import { Backlink, ResolvedLink } from "./document-link.ts";
import { Document, DocumentView } from "./document.ts";
import { RestoreInput, Revision, RevisionBody, RevisionKind, SaveInput } from "./revision.ts";
import { Context, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";

import { Slug } from "../ids.ts";
import { Access, Invitation, MemberAccess } from "./access.ts";
import { Entitlements } from "./entitlements.ts";
import {
  Forbidden,
  LimitReached,
  StaleRevision,
  InvalidInput,
  NotFound,
  StaleAuthorization,
  Unauthenticated,
} from "./errors.ts";
import { InvitationId, RevisionId, DocumentId, UserId, WorkspaceId } from "./ids.ts";
import { RoomSnapshot } from "./room.ts";
import { Member, Role, Workspace } from "./workspace.ts";

/**
 * Answers a request whose path, query, headers or body does not decode with `InvalidInput` naming the
 * field, in place of the `HttpApi`'s empty `400`. The Worker provides it once, where the API is built.
 */
export class DecodeFailures extends HttpApiMiddleware.Service<DecodeFailures>()(
  "@prddd/contract/hosted/DecodeFailures",
  { error: InvalidInput },
) {}

/** A signed-in person: the name, email and picture their first sign-in brought. */
export const User = Schema.Struct({
  email: Schema.NonEmptyString,
  id: UserId,
  image: Schema.NullOr(Schema.String),
  name: Schema.String,
});
export type User = typeof User.Type;

/** The person a request is signed in as, provided by `Authentication`. */
export class CurrentUser extends Context.Service<CurrentUser, User>()(
  "@prddd/contract/hosted/CurrentUser",
) {}

/** Resolves the request's session to `CurrentUser`; a request with none is `Unauthenticated`. */
export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentUser }
>()("@prddd/contract/hosted/Authentication", { error: Unauthenticated }) {}

/** A workspace the person belongs to, with their role in it and the plan it is on. */
export const MyWorkspace = Workspace.pipe(Schema.fieldsAssign({ plan: Slug, role: Role }));
export type MyWorkspace = typeof MyWorkspace.Type;

/** A document the person holds a grant on in a workspace they are not a member of. */
export const SharedDocument = Schema.Struct({
  access: Access,
  id: DocumentId,
  title: Schema.String,
  workspaceName: Schema.String,
});
export type SharedDocument = typeof SharedDocument.Type;

/** What `GET /api/me` returns. */
export const Me = Schema.Struct({
  sharedWithMe: Schema.Array(SharedDocument),
  user: User,
  workspaces: Schema.Array(MyWorkspace),
});
export type Me = typeof Me.Type;

/**
 * What `POST /api/workspaces` takes. A name with a lone surrogate is refused: D1 would store it
 * changed.
 */
export const NewWorkspace = Schema.Struct({
  name: Workspace.fields.name.check(Schema.isPattern(/^\P{Cs}*$/u)),
});
export type NewWorkspace = typeof NewWorkspace.Type;

/**
 * A way in. Each one an operator turns on in `PRDDD_AUTH` needs its own secrets. The order here is
 * the order the sign-in screen lists them in, and the order `GET /api/sign-in-ways` answers in.
 */
export const Way = Schema.Literals(["github", "google", "cloudflare", "email"]);
export type Way = typeof Way.Type;

/**
 * Why a Cloudflare sign-in sent the browser back signed out, as the `error` of the address it sends
 * it to: a first sign-in mailed a link that confirms the email (`cloudflare_link_sent`), or that link
 * was opened in a browser that did not start the sign-in (`cloudflare_other_browser`).
 */
export const CloudflareSignInNotice = Schema.Literals([
  "cloudflare_link_sent",
  "cloudflare_other_browser",
]);
export type CloudflareSignInNotice = typeof CloudflareSignInNotice.Type;

/** What `GET /api/sign-in-ways` returns: the ways the operator turned on, in the order of `Way`. */
export const WaysIn = Schema.Struct({ ways: Schema.Array(Way) });
export type WaysIn = typeof WaysIn.Type;

export class MeApi extends HttpApiGroup.make("me")
  .add(HttpApiEndpoint.get("me", "/api/me", { success: Me }))
  .middleware(Authentication) {}

/** Open to a person who has not signed in: the sign-in screen asks which ways in are on. */
export class SignInApi extends HttpApiGroup.make("signIn").add(
  HttpApiEndpoint.get("ways", "/api/sign-in-ways", { success: WaysIn }),
) {}

export class WorkspacesApi extends HttpApiGroup.make("workspaces")
  .add(
    HttpApiEndpoint.post("create", "/api/workspaces", {
      payload: NewWorkspace,
      success: MyWorkspace,
    }),
  )
  .middleware(Authentication) {}

export const CheckoutBody = Schema.Struct({
  plan: Slug,
  seats: Schema.Int.check(Schema.isGreaterThan(0)),
});
export const RedirectReply = Schema.Struct({ url: Schema.NonEmptyString });

export class BillingApi extends HttpApiGroup.make("billing").add(
  HttpApiEndpoint.post("checkout", "/api/workspaces/:id/billing/checkout", {
    params: { id: WorkspaceId },
    payload: CheckoutBody,
    error: [NotFound, Unauthenticated, Forbidden, InvalidInput],
    success: RedirectReply,
  }),
  HttpApiEndpoint.post("portal", "/api/workspaces/:id/billing/portal", {
    params: { id: WorkspaceId },
    error: [NotFound, Unauthenticated, Forbidden, InvalidInput],
    success: RedirectReply,
  }),
) {}

/**
 * A workspace's entitlements, for its members. The request's principal comes from its session or
 * agent token, so a revoked agent token is `Unauthenticated` and anyone else who is not a member gets
 * the `NotFound` a workspace that does not exist gets.
 */
export class EntitlementsApi extends HttpApiGroup.make("entitlements").add(
  HttpApiEndpoint.get("entitlements", "/api/workspaces/:id/entitlements", {
    error: [NotFound, Unauthenticated],
    params: { id: WorkspaceId },
    success: Entitlements,
  }),
) {}

/**
 * What a document's room holds, for anyone `document.read` allows. Anyone else gets the `NotFound`
 * a document that does not exist gets, and a revoked agent token is `Unauthenticated`.
 */
export class RoomStateApi extends HttpApiGroup.make("roomState").add(
  HttpApiEndpoint.get("state", "/api/documents/:id/state", {
    error: [NotFound, Unauthenticated],
    params: { id: DocumentId },
    success: RoomSnapshot,
  }),
) {}

/**
 * The room's WebSocket, for anyone `document.read` allows: the request upgrades, and the room sends
 * each `RoomMessage` the socket may see. A request that does not ask to upgrade is `InvalidInput`,
 * and one the room refuses twice as decided under a stale epoch is `StaleAuthorization`.
 */
export class RoomSocketApi extends HttpApiGroup.make("roomSocket").add(
  HttpApiEndpoint.get("live", "/api/documents/:id/live", {
    error: [InvalidInput, NotFound, StaleAuthorization, Unauthenticated],
    params: { id: DocumentId },
  }),
) {}

/**
 * The hosted Worker's API. Each group joins with `.add` before `.middleware(DecodeFailures)`: a middleware
 * reaches only the endpoints already in the API.
 */
const revisionReadErrors = [NotFound, Unauthenticated] as const;
const revisionWriteErrors = [
  NotFound,
  Forbidden,
  Unauthenticated,
  StaleAuthorization,
  StaleRevision,
  InvalidInput,
] as const;
const created = RevisionBody.pipe(Schema.annotate({ httpApiStatus: 201 }));
export class RevisionsApi extends HttpApiGroup.make("revisions")
  .add(
    HttpApiEndpoint.post("save", "/api/documents/:id/revisions", {
      params: { id: DocumentId },
      payload: SaveInput,
      success: created,
      error: revisionWriteErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("list", "/api/documents/:id/revisions", {
      params: { id: DocumentId },
      query: { kind: RevisionKind },
      success: Schema.Array(Revision),
      error: revisionReadErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("read", "/api/documents/:id/revisions/:rev", {
      params: { id: DocumentId, rev: RevisionId },
      success: RevisionBody,
      error: revisionReadErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("restore", "/api/documents/:id/restore", {
      params: { id: DocumentId },
      payload: RestoreInput,
      success: created,
      error: revisionWriteErrors,
    }),
  ) {}

export const CreateDocumentInput = Schema.Struct({
  clientId: Schema.NonEmptyString,
  title: Schema.optionalKey(Document.fields.title),
  markdown: Schema.optionalKey(Schema.String),
});
export const RenameDocumentInput = Schema.Struct({ title: Document.fields.title });
export class DocumentsApi extends HttpApiGroup.make("documents")
  .add(
    HttpApiEndpoint.post("create", "/api/workspaces/:id/documents", {
      params: { id: WorkspaceId },
      payload: CreateDocumentInput,
      success: Document.pipe(Schema.annotate({ httpApiStatus: 201 })),
      error: [
        NotFound,
        Forbidden,
        Unauthenticated,
        StaleAuthorization,
        StaleRevision,
        InvalidInput,
        LimitReached,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.get("list", "/api/workspaces/:id/documents", {
      params: { id: WorkspaceId },
      query: { q: Schema.optionalKey(Schema.String) },
      success: Schema.Array(Document),
      error: [NotFound, Forbidden, Unauthenticated],
    }),
  )
  .add(
    HttpApiEndpoint.get("read", "/api/documents/:id", {
      params: { id: DocumentId },
      success: DocumentView,
      error: [NotFound, Forbidden, Unauthenticated],
    }),
  )
  .add(
    HttpApiEndpoint.patch("rename", "/api/documents/:id", {
      params: { id: DocumentId },
      payload: RenameDocumentInput,
      success: Document,
      error: revisionWriteErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("export", "/api/documents/:id/export", {
      params: { id: DocumentId },
      query: { kind: Schema.optionalKey(RevisionKind), revision: Schema.optionalKey(RevisionId) },
      success: Schema.String.pipe(
        Schema.annotate({ "~httpApiEncoding": { _tag: "Text", contentType: "text/markdown" } }),
      ),
      error: [NotFound, Forbidden, Unauthenticated],
    }),
  ) {}

export class VisibilityApi extends HttpApiGroup.make("visibility").add(
  HttpApiEndpoint.patch("change", "/api/documents/:id/visibility", {
    params: { id: DocumentId },
    payload: Schema.Struct({
      visibility: Document.fields.visibility,
      acknowledged: Schema.optionalKey(Schema.Boolean),
    }),
    error: [NotFound, Forbidden, Unauthenticated, InvalidInput, LimitReached, StaleAuthorization],
  }),
) {}
export const PublicEntry = Schema.Struct({
  id: Document.fields.id,
  workspaceId: Document.fields.workspaceId,
  title: Document.fields.title,
  updatedAt: Document.fields.updatedAt,
});
export type PublicEntry = typeof PublicEntry.Type;

export class PublicDocumentsApi extends HttpApiGroup.make("publicDocuments").add(
  HttpApiEndpoint.get("search", "/api/public/documents", {
    query: { q: Schema.optionalKey(Schema.String) },
    success: Schema.Array(PublicEntry),
  }),
) {}
export class DocumentLinksApi extends HttpApiGroup.make("documentLinks")
  .add(
    HttpApiEndpoint.get("links", "/api/documents/:id/links", {
      params: { id: DocumentId },
      success: Schema.Array(ResolvedLink),
      error: [NotFound, Unauthenticated],
    }),
  )
  .add(
    HttpApiEndpoint.get("backlinks", "/api/documents/:id/backlinks", {
      params: { id: DocumentId },
      success: Schema.Array(Backlink),
      error: [NotFound, Unauthenticated],
    }),
  ) {}
const error = [
  Forbidden,
  InvalidInput,
  LimitReached,
  NotFound,
  Unauthenticated,
  StaleAuthorization,
] as const;
const workspace = { id: WorkspaceId },
  document = { id: DocumentId };
const member = { id: WorkspaceId, user: UserId },
  grant = { id: DocumentId, user: UserId };
const token = { token: Schema.String };
const email = Schema.String.check(
  Schema.isMaxLength(320),
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u),
);
export class MembersApi extends HttpApiGroup.make("members")
  .add(
    HttpApiEndpoint.get("listMembers", "/api/workspaces/:id/members", {
      params: workspace,
      success: MembersReply,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.post("inviteMember", "/api/workspaces/:id/invitations", {
      params: workspace,
      payload: Schema.Struct({ email, role: InviteRole }),
      success: Invitation,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.delete("cancelInvite", "/api/workspaces/:id/invitations/:inv", {
      params: { id: WorkspaceId, inv: InvitationId },
      error,
    }),
  )
  .add(
    HttpApiEndpoint.patch("changeRole", "/api/workspaces/:id/members/:user", {
      params: member,
      payload: Schema.Struct({ role: Role }),
      success: Member,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.delete("removeMember", "/api/workspaces/:id/members/:user", {
      params: member,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.post("inviteGuest", "/api/documents/:id/invitations", {
      params: document,
      payload: Schema.Struct({ email, access: GuestAccess }),
      success: Invitation,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.put("setGrant", "/api/documents/:id/grants/:user", {
      params: grant,
      payload: Schema.Struct({ access: Access }),
      error,
    }),
  )
  .add(
    HttpApiEndpoint.delete("removeGrant", "/api/documents/:id/grants/:user", {
      params: grant,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.put("setMemberAccess", "/api/documents/:id/member-access", {
      params: document,
      payload: Schema.Struct({ memberAccess: MemberAccess }),
      error,
    }),
  )
  .add(
    HttpApiEndpoint.get("getAccess", "/api/documents/:id/access", {
      params: document,
      success: AccessReply,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.get("offer", "/api/invitations/:token", {
      params: token,
      success: InvitationOffer,
      error,
    }),
  )
  .add(
    HttpApiEndpoint.post("acceptInvite", "/api/invitations/:token/accept", {
      params: token,
      error,
    }),
  ) {}

export class AgentsApi extends HttpApiGroup.make("agents")
  .add(
    HttpApiEndpoint.get("list", "/api/workspaces/:id/agents", {
      params: { id: WorkspaceId },
      success: Schema.Array(Agent),
      error: [Forbidden, NotFound, Unauthenticated],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/api/workspaces/:id/agents", {
      params: { id: WorkspaceId },
      payload: Schema.Struct({ name: Schema.NonEmptyString, scope: AgentScope }),
      success: Schema.Struct({ agent: Agent, token: Schema.String }),
      error: [Forbidden, InvalidInput, NotFound, Unauthenticated],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/api/workspaces/:id/agents/:agent", {
      params: { id: WorkspaceId, agent: AgentId },
      error: [Forbidden, NotFound, Unauthenticated],
    }),
  )
  .add(
    HttpApiEndpoint.post("progress", "/api/documents/:id/events", {
      params: { id: DocumentId },
      payload: Schema.Struct({
        events: Schema.Array(Schema.Struct({ id: EventId, event: ProgressEvent })).check(
          Schema.isMaxLength(500),
        ),
      }),
      success: Schema.Struct({ stored: Schema.Int }),
      error: [Forbidden, NotFound, Unauthenticated, StaleAuthorization],
    }),
  ) {}

export class PlansApi extends HttpApiGroup.make("plans")
  .add(
    HttpApiEndpoint.post("upload", "/api/documents/:id/plan", {
      params: { id: DocumentId },
      payload: PlanUpload,
      success: PlanRecord,
      error: [Forbidden, NotFound, Unauthenticated, StaleAuthorization],
    }),
  )
  .add(
    HttpApiEndpoint.get("read", "/api/documents/:id/plan", {
      params: { id: DocumentId },
      success: Schema.Struct({ record: PlanViewRecord, snapshot: Schema.Json }),
      error: [NotFound, Unauthenticated],
    }),
  ) {}
export class ApprovalsApi extends HttpApiGroup.make("approvals").add(
  HttpApiEndpoint.post("approve", "/api/documents/:id/tasks/:task/approve", {
    params: { id: DocumentId, task: TaskId },
    payload: Schema.Struct({ clientId: Schema.NonEmptyString }),
    success: GateApproval,
    error: [Conflict, Forbidden, NotFound, Unauthenticated, StaleAuthorization],
  }),
) {}
const id = { id: DocumentId },
  root = { ...id, root: NoteId },
  note = { ...id, note: NoteId };
const writeErrors = [
  Forbidden,
  InvalidInput,
  NotFound,
  StaleAuthorization,
  Unauthenticated,
] as const;
const readErrors = [NotFound, Unauthenticated] as const;
const create = CommentCreate.pipe(Schema.fieldsAssign({ clientId: Schema.NonEmptyString }));
export const StartThread = create.pipe(Schema.fieldsAssign({ anchor: Anchor }));
export class DiscussionApi extends HttpApiGroup.make("discussion")
  .add(
    HttpApiEndpoint.get("list", "/api/documents/:id/threads", {
      params: id,
      success: Schema.Array(ThreadView),
      error: readErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("thread", "/api/documents/:id/threads/:root", {
      params: root,
      success: ThreadView,
      error: readErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("comment", "/api/documents/:id/comments/:note", {
      params: note,
      success: Comment,
      error: readErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("start", "/api/documents/:id/threads", {
      params: id,
      payload: StartThread,
      success: Comment,
      error: writeErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("reply", "/api/documents/:id/threads/:root/replies", {
      params: root,
      payload: create,
      success: Comment,
      error: writeErrors,
    }),
  )
  .add(
    HttpApiEndpoint.patch("edit", "/api/documents/:id/comments/:note", {
      params: note,
      payload: CommentEdit,
      success: Comment,
      error: [Forbidden, InvalidInput, NotFound, StaleAuthorization, Unauthenticated, StaleComment],
    }),
  )
  .add(
    HttpApiEndpoint.post("resolve", "/api/documents/:id/threads/:root/resolve", {
      params: root,
      success: ThreadView,
      error: writeErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("reopen", "/api/documents/:id/threads/:root/reopen", {
      params: root,
      success: ThreadView,
      error: writeErrors,
    }),
  ) {}

export class ConnectionsApi extends HttpApiGroup.make("connections").add(
  HttpApiEndpoint.post("record", "/api/documents/:id/connection", {
    params: { id: DocumentId },
    payload: Schema.Struct({ remoteUrl: Schema.NullOr(Schema.NonEmptyString) }),
    error: [NotFound, Forbidden, Unauthenticated, InvalidInput],
  }),
) {}
export const HostedApi = HttpApi.make("hosted")
  .add(MeApi)
  .add(SignInApi)
  .add(WorkspacesApi)
  .add(EntitlementsApi)
  .add(BillingApi)
  .add(RoomStateApi)
  .add(RevisionsApi)
  .add(AgentsApi)
  .add(PlansApi)
  .add(ApprovalsApi)
  .add(DiscussionApi)
  .add(MembersApi)
  .add(DocumentsApi)
  .add(ConnectionsApi)
  .add(VisibilityApi)
  .add(PublicDocumentsApi)
  .add(DocumentLinksApi)
  .add(RoomSocketApi)
  .middleware(DecodeFailures);
