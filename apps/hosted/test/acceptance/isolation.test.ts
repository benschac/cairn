import {
  DocumentId,
  DocumentView,
  HostedApi,
  ResolvedLink,
  ThreadView,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, MutableRef, Record, Schema, String } from "effect";
import { HttpApi } from "effect/http-api";
import { address, answerOf, migrate, send, signIn } from "../hosted-fixture.ts";
import { snapshot } from "../plan-fixture.ts";
import {
  answered,
  call,
  createDocument,
  createTeam,
  inviteCommenter,
  startThread,
  textOf,
} from "./steps.ts";

// `spec.hosted-launch.launch-acceptance`: a user of another workspace reads and changes none of a
// workspace's PRDs, and cannot tell that one exists.

/** Every route under a document, as the contract's one list of routes has it. */
const listed = MutableRef.make<ReadonlyArray<{ readonly method: string; readonly path: string }>>(
  [],
);
HttpApi.reflect(HostedApi, {
  onEndpoint: ({ endpoint }) => {
    MutableRef.update(listed, Array.append({ method: endpoint.method, path: endpoint.path }));
  },
  onGroup: () => undefined,
});
const documentRoutes = Array.filter(MutableRef.get(listed), (route) =>
  String.startsWith("/api/documents/:id")(route.path),
);
const keyOf = (route: { readonly method: string; readonly path: string }) =>
  `${route.method} ${route.path}`;

/** What the victim's PRD holds, and what a route's request names in it. */
interface World {
  readonly params: Record<string, string>;
  readonly document: string;
  readonly ownerCookie: string;
  readonly team: string;
  readonly outsiderWorkspace: string;
  readonly requesters: Record<"guest elsewhere" | "outsider" | "signed out", string>;
}

const manifestHash = String.repeat(64)("a");
const saying = (text: string) => ({ body: text, clientId: "isolation-" + text });

/**
 * The request each route is asked with: a body that decodes and a query that is valid, so the answer
 * comes from who is asking and not from how the request was made.
 */
const requests: Record<
  string,
  (world: World) => { readonly body?: unknown; readonly query?: string }
> = {
  "DELETE /api/documents/:id/grants/:user": () => ({}),
  "GET /api/documents/:id": () => ({}),
  "GET /api/documents/:id/access": () => ({}),
  "GET /api/documents/:id/backlinks": () => ({}),
  "GET /api/documents/:id/comments/:note": () => ({}),
  "GET /api/documents/:id/export": () => ({}),
  "GET /api/documents/:id/links": () => ({}),
  "GET /api/documents/:id/live": () => ({}),
  "GET /api/documents/:id/plan": () => ({}),
  "GET /api/documents/:id/revisions": () => ({ query: "?kind=prd" }),
  "GET /api/documents/:id/revisions/:rev": () => ({}),
  "GET /api/documents/:id/state": () => ({}),
  "GET /api/documents/:id/threads": () => ({}),
  "GET /api/documents/:id/threads/:root": () => ({}),
  "PATCH /api/documents/:id": () => ({ body: { title: "Taken over" } }),
  "PATCH /api/documents/:id/comments/:note": () => ({ body: { body: "Rewritten", version: 1 } }),
  "PATCH /api/documents/:id/visibility": () => ({
    body: { acknowledged: true, visibility: "public" },
  }),
  "POST /api/documents/:id/connection": () => ({ body: { remoteUrl: null } }),
  "POST /api/documents/:id/events": () => ({ body: { events: [] } }),
  "POST /api/documents/:id/invitations": () => ({
    body: { access: "comment", email: "stranger@example.test" },
  }),
  "POST /api/documents/:id/plan": () => ({
    body: { clientId: "isolation-plan", manifestHash, snapshot, source: null },
  }),
  "POST /api/documents/:id/restore": ({ params }) => ({
    body: { base: params["rev"], clientId: "isolation-restore", revision: params["rev"] },
  }),
  "POST /api/documents/:id/revisions": ({ params }) => ({
    body: {
      base: params["rev"],
      clientId: "isolation-save",
      kind: "prd",
      markdown: "# Taken over\n",
    },
  }),
  "POST /api/documents/:id/tasks/:task/approve": () => ({ body: { clientId: "isolation-gate" } }),
  "POST /api/documents/:id/threads": ({ params }) => ({
    body: {
      ...saying("An intruder's thread"),
      anchor: {
        document: params["id"],
        on: "prd",
        quote: null,
        revision: params["rev"],
        section: null,
      },
    },
  }),
  "POST /api/documents/:id/threads/:root/reopen": () => ({}),
  "POST /api/documents/:id/threads/:root/replies": () => ({ body: saying("An intruder's reply") }),
  "POST /api/documents/:id/threads/:root/resolve": () => ({}),
  "PUT /api/documents/:id/grants/:user": () => ({ body: { access: "read" } }),
  "PUT /api/documents/:id/member-access": () => ({ body: { memberAccess: "read" } }),
};

const asked = Effect.fn("asked")(function* (
  route: (typeof documentRoutes)[number],
  world: World,
  document: string,
  cookie: string,
) {
  const params = Record.set(world.params, "id", document);
  const request = yield* Effect.fromOption(Record.get(requests, keyOf(route)));
  const { body, query = "" } = request({ ...world, params });
  const path = Array.reduce(Record.toEntries(params), route.path, (current, [name, value]) =>
    String.replace(`:${name}`, value)(current),
  );
  const response = yield* call(
    route.method,
    path + query,
    cookie,
    body,
    String.endsWith("/live")(route.path) ? { upgrade: "websocket" } : {},
  );
  return {
    body: yield* textOf(response),
    contentType: response.headers.get("content-type"),
    socket: response.webSocket === null,
    status: response.status,
  };
});

/** The victim's team, a private PRD with a thread, and three kinds of person who must not see it. */
const world = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("isolation-owner"));
      const team = yield* createTeam(owner.cookie, "Isolated team");
      const doc = yield* createDocument(team.id, owner.cookie, {
        clientId: "private",
        markdown: "# Private plan {#prd.goal}\n\nOnly the team reads this.\n",
      });
      const elsewhere = yield* createDocument(team.id, owner.cookie, { clientId: "elsewhere" });
      const note = yield* startThread(doc.id, doc.current.prd, "A private remark", owner.cookie);
      const guest = yield* inviteCommenter(elsewhere.id, owner.cookie, "isolation-guest");
      const outsider = yield* signIn(address("isolation-outsider"));
      return {
        document: doc.id,
        ownerCookie: owner.cookie,
        outsiderWorkspace: outsider.workspaceId,
        team: team.id,
        params: {
          id: doc.id,
          note: note.id,
          rev: doc.current.prd,
          root: note.thread,
          task: "t1",
          user: owner.userId,
        },
        requesters: {
          "guest elsewhere": guest.cookie,
          outsider: outsider.cookie,
          "signed out": "",
        },
      } satisfies World;
    }),
  ),
);

it.effect("every route under a document has a request the isolation property makes", () =>
  Effect.sync(() => {
    expect(Array.sort(Array.map(documentRoutes, keyOf), String.Order)).toEqual(
      Array.sort(Record.keys(requests), String.Order),
    );
  }),
);

/** The PRDs of `workspace` that match "Private", as `cookie`'s owner is told. */
const listOf = (workspace: string, cookie: string) =>
  call("GET", `/api/workspaces/${workspace}/documents?q=Private`, cookie).pipe(
    Effect.flatMap(answered),
  );

it.effect(
  "search and a link from a PRD the outsider can read show nothing of the private PRD",
  () =>
    Effect.gen(function* () {
      const w = yield* world;
      const secret = "Private plan";
      // The workspace's PRD list answers an outsider as it answers for a workspace that does not exist.
      const lists = yield* Effect.forEach(Record.toEntries(w.requesters), ([who, cookie]) =>
        Effect.gen(function* () {
          const real = yield* listOf(w.team, cookie);
          const none = yield* listOf("w_000000000000", cookie);
          expect({ answer: real, who }).toEqual({ answer: none, who });
          expect(real.status).toBeGreaterThanOrEqual(400);
          return real;
        }),
      );
      expect(Array.length(lists)).toBe(3);
      // Public search and discovery do not list it, and no body that answers a search names it.
      const discovery = yield* Effect.forEach(
        ["/api/public/documents?q=Private", "/explore?q=Private", "/sitemap.xml"],
        (route) => send(route).pipe(Effect.flatMap(answered)),
      );
      expect(
        Array.filter(
          Array.appendAll(discovery, lists),
          ({ body }) => String.includes(secret)(body) || String.includes(w.document)(body),
        ),
      ).toEqual([]);
      // The outsider's own PRD links to it: the link is unavailable, with no title, section or text of it.
      const href = `doc:${w.document}#prd.goal`;
      const mine = yield* createDocument(w.outsiderWorkspace, w.requesters.outsider, {
        clientId: "links-out",
        markdown: `# Mine {#prd.mine}\n\n[Their goal](${href})\n`,
      });
      const links = yield* send(`/api/documents/${mine.id}/links`, {
        cookie: w.requesters.outsider,
      }).pipe(Effect.flatMap(answerOf(Schema.Array(ResolvedLink))));
      expect(links.body).toEqual([{ href, state: "unavailable" }]);
      const page = yield* send(`/w/${w.outsiderWorkspace}/d/${mine.id}`, {
        cookie: w.requesters.outsider,
      }).pipe(Effect.flatMap(answered));
      expect(String.includes(secret)(page.body)).toBe(false);
      expect(String.includes("Only the team reads this.")(page.body)).toBe(false);
    }),
);

it.effect.prop(
  "a person outside the workspace gets the answer for a PRD that does not exist, on every route, and changes nothing",
  [DocumentId],
  ([unknown]) =>
    Effect.gen(function* () {
      const w = yield* world;
      yield* Effect.forEach(
        Array.flatMap(documentRoutes, (route) =>
          Array.map(Record.toEntries(w.requesters), (requester) => [route, requester] as const),
        ),
        ([route, [who, cookie]]) =>
          Effect.gen(function* () {
            const real = yield* asked(route, w, w.document, cookie);
            const none = yield* asked(route, w, unknown, cookie);
            expect({ answer: real, route: keyOf(route), who }).toEqual({
              answer: none,
              route: keyOf(route),
              who,
            });
            // A socket is never opened, and the answer is a refusal, `404` for a signed-in person.
            expect(real.socket).toBe(true);
            // Each route refuses with the answer for a missing PRD: `404`, or `401` where nobody is signed in.
            expect(cookie === "" ? [401, 404] : [404]).toContain(real.status);
          }),
      );
      // Nothing the requests asked for happened: the PRD, its thread and who may see it are as they were.
      const view = yield* send("/api/documents/" + w.document, { cookie: w.ownerCookie }).pipe(
        Effect.flatMap(answerOf(DocumentView)),
      );
      expect(view.body).toMatchObject({
        markdown: "# Private plan {#prd.goal}\n\nOnly the team reads this.\n",
        memberAccess: "edit",
        title: "Private plan",
        visibility: "private",
      });
      const threads = yield* send(`/api/documents/${w.document}/threads`, {
        cookie: w.ownerCookie,
      }).pipe(Effect.flatMap(answerOf(Schema.Array(ThreadView))));
      expect(
        Array.map(threads.body, (thread) => [thread.status, Array.length(thread.comments)]),
      ).toEqual([["open", 1]]);
    }),
  { arbitrary: { runs: 5 }, timeout: 60_000 },
);
