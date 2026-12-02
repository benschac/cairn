import {
  Document,
  DocumentView,
  Entitlements,
  Me,
  MyWorkspace,
  type ThreadView,
} from "@prddd/contract/hosted";
import { Effect, Option, Record, Result, Schema, Struct } from "effect";
import { vi } from "vitest";

import { DocumentsMessage, type Loaded } from "../../src/hosted/directory.ts";
import { DiscussionMessage } from "../../src/hosted/discussion.ts";
import { discussionMessage } from "../../src/hosted/discussionUpdate.ts";
import { DocLinksMessage, type LinkFacts } from "../../src/hosted/docLinks.ts";
import { docLinksMessage } from "../../src/hosted/docLinksUpdate.ts";
import { documentsMessage } from "../../src/hosted/documents.ts";
import { HostedMessage } from "../../src/hosted/message.ts";
import { Identity, type Way } from "../../src/hosted/model.ts";
import { hostedMessage } from "../../src/message.ts";

// What the hosted shell's tests share: the hosted build, a stub server, and the workspaces and
// answers of a person who has signed in or not.

/** The viewer as the hosted build: `__PRDDD_SOURCE__` names that source for as long as `effect` runs. */
export const inHostedBuild = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.sync(() => vi.stubGlobal("__PRDDD_SOURCE__", "hosted")).pipe(
    Effect.flatMap(() => effect),
    Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())),
  );

/** A server that answers every request the same way, on a page that has an origin. */
export const answering = (body: string, status: number) =>
  Effect.sync(() => {
    vi.stubGlobal("location", new URL("https://prddd.test/"));
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(body, { status })));
  });

/** A server that answers each path with its own reply, and any other path `404`, on a page that has an origin. */
export const answeringEach = (
  replies: Readonly<Record<string, { readonly body: string; readonly status: number }>>,
) =>
  Effect.sync(() => {
    vi.stubGlobal("location", new URL("https://prddd.test/"));
    vi.stubGlobal("fetch", (url: URL | string) => {
      const reply = Option.getOrElse(Record.get(replies, new URL(String(url)).pathname), () => ({
        body: "",
        status: 404,
      }));
      return Promise.resolve(new Response(reply.body, { status: reply.status }));
    });
  });

const workspaceOf = (id: string, name: string, kind: "personal" | "team") => ({
  createdAt: "2026-11-01T10:00:00.000Z",
  id,
  kind,
  name,
  plan: "free",
  role: "owner",
});

/** Ada's personal workspace, as the server sends it. */
export const PERSONAL = workspaceOf("w_aaaaaaaaaaaa", "Ada's workspace", "personal");

/** A team workspace named Acme, as the server sends it. */
export const ACME = workspaceOf("w_bbbbbbbbbbbb", "Acme", "team");

/** The workspace `POST /api/workspaces` answers with. */
export const decodeWorkspace = Schema.decodeUnknownSync(MyWorkspace);

/** Ada, with these workspaces and these documents shared with her. */
export const meOf = (
  workspaces: ReadonlyArray<typeof PERSONAL>,
  sharedWithMe: ReadonlyArray<{
    readonly access: string;
    readonly id: string;
    readonly title: string;
    readonly workspaceName: string;
  }> = [],
) =>
  Schema.decodeUnknownSync(Me)({
    sharedWithMe,
    user: { email: "ada@example.com", id: "u_ada", image: null, name: "Ada" },
    workspaces,
  });

/** The first `GET /api/me`, answered with a signed-in person. */
export const signedIn = (me: Me, maybeLast: Option.Option<string> = Option.none()) =>
  hostedMessage(
    HostedMessage.SettledLoadMe({ result: Result.succeed(Identity.SignedIn({ maybeLast, me })) }),
  );

/** The first `GET /api/me`, answered `401`, with the ways the screen offers. */
export const signedOut = (ways: ReadonlyArray<Way>) =>
  hostedMessage(
    HostedMessage.SettledLoadMe({ result: Result.succeed(Identity.SignedOut({ ways })) }),
  );

// THE PRD LIST

/** The plan the fixtures use: three PRDs, three private ones, three members. */
export const FREE_LIMITS: {
  readonly guestsPerPrd: number | null;
  readonly members: number | null;
  readonly privatePrds: number | null;
  readonly prds: number | null;
  readonly publicPrds: number | null;
} = {
  guestsPerPrd: 5,
  members: 3,
  privatePrds: 3,
  prds: 3,
  publicPrds: null,
};

/** What `GET /api/workspaces/:id/entitlements` says of a workspace on the free plan, with these counts. */
export const entitlementsOf = (
  usage: { readonly prds?: number; readonly privatePrds?: number } = {},
  overrides: { readonly billing?: "managed" | "off"; readonly limits?: typeof FREE_LIMITS } = {},
) =>
  Schema.decodeUnknownSync(Entitlements)({
    billing: Option.getOrElse(Option.fromUndefinedOr(overrides.billing), () => "managed"),
    graceEndsAt: null,
    limits: Option.getOrElse(Option.fromUndefinedOr(overrides.limits), () => FREE_LIMITS),
    overLimit: [],
    plan: "free",
    status: "free",
    usage: Struct.assign({ members: 1, privatePrds: 0, prds: 0, publicPrds: 0 }, usage),
  });

/** A PRD of a workspace, as the directory lists it. */
export const documentOf = (id: string, title: string, workspace: string = PERSONAL.id) =>
  Schema.decodeUnknownSync(Document)({
    createdAt: "2026-11-02T10:00:00.000Z",
    createdBy: "u_ada",
    current: { prd: "rev_aaaaaaaaaaaa", spec: null },
    id,
    memberAccess: "edit",
    title,
    updatedAt: "2026-11-03T10:00:00.000Z",
    visibility: "private",
    workspaceId: workspace,
  });

/** What `GET /api/documents/:id` answers for a PRD that has no plan. */
export const viewOf = (document: Document, markdown: string, access = "edit") =>
  Schema.decodeUnknownSync(DocumentView)(
    Struct.assign(Schema.encodeSync(Document)(document), { access, hasPlan: false, markdown }),
  );

/** The workspace's documents and entitlements, as the Command that asks for them answers. */
export const loadedOf = (
  documents: ReadonlyArray<Document>,
  entitlements: Entitlements = entitlementsOf(),
): Loaded => ({ documents, entitlements });

/** The Message of `LoadWorkspace` answering with `result`, for the filter it was asked with. */
export const workspaceLoaded = (
  workspace: string,
  result: Result.Result<Loaded, string>,
  filter = "",
) => documentsMessage(DocumentsMessage.SettledLoadWorkspace({ filter, result, workspace }));

// THE COMMENT THREADS

/** The Message of `LoadThreads` answering with `threads` (none by default), for the PRD it was asked about. */
export const threadsLoaded = (
  document: string,
  threads: ReadonlyArray<ThreadView> = [],
  result: Result.Result<ReadonlyArray<ThreadView>, string> = Result.succeed(threads),
) => discussionMessage(DiscussionMessage.SettledLoadThreads({ document, result }));

// THE LINKS BETWEEN PRDS

/** What `GET /api/documents/:id/links` and `.../backlinks` answer for a PRD with neither. */
export const NO_LINK_FACTS: LinkFacts = { backlinks: [], links: [] };

/** The Message of `LoadDocLinks` answering with `result`, for the PRD it was asked about. */
export const docLinksLoaded = (
  document: string,
  result: Result.Result<LinkFacts, string> = Result.succeed(NO_LINK_FACTS),
) => docLinksMessage(DocLinksMessage.SettledLoadDocLinks({ document, result }));
