import { env } from "cloudflare:workers";
import {
  Document,
  DocumentView,
  Me,
  PublicEntry,
  ResolvedLink,
  Revision,
  RevisionBody,
  ThreadView,
} from "@prddd/contract/hosted";
import { expect, it } from "@effect/vitest";
import { Array, Effect, Schema, String } from "effect";
import { address, answerOf, migrate, post, send, signIn } from "../hosted-fixture.ts";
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

/** How many subscriptions and checkouts each workspace has: none, when no checkout was asked for. */
const billingRows = (workspaces: ReadonlyArray<string>) =>
  Effect.map(
    Effect.forEach(
      Array.flatMap(workspaces, (workspace) =>
        Array.map(["subscriptions", "billing_checkouts"], (table) => ({ table, workspace })),
      ),
      ({ table, workspace }) => countOf(table, workspace),
    ),
    Array.map(Number),
  );

const countOf = (table: string, workspace: string) =>
  Effect.promise(() =>
    env.DB.prepare(`select count(*) as n from ${table} where workspace_id=?`)
      .bind(workspace)
      .first<number>("n"),
  );

// Flow 1, `spec.hosted-launch.launch-acceptance`: a new user, two PRDs, a guest on one of them.
it.effect(
  "a new user works on two PRDs with no checkout and no plan, and a guest on one cannot find the other",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      // 1. Signing up by magic link.
      const owner = yield* signIn(address("launch-owner"));
      const atSignUp = yield* billingRows([owner.workspaceId]);
      expect(atSignUp).toEqual([0, 0]);
      // 2. A team workspace, and two PRDs: one written, one imported.
      const team = yield* createTeam(owner.cookie, "Launch team");
      const written = yield* createDocument(team.id, owner.cookie, {
        clientId: "written",
        title: "Heron roadmap",
      });
      const imported = yield* createDocument(team.id, owner.cookie, {
        clientId: "imported",
        markdown: "# Bittern budget {#prd.goal}\n\nImported from a file.\n",
      });
      expect(imported.title).toBe("Bittern budget");

      // 3. Each is read, saved, exported and discussed, and neither has a plan.
      const walk = ({ doc, markdown }: { readonly doc: Document; readonly markdown: string }) =>
        Effect.gen(function* () {
          const base = "/api/documents/" + doc.id;
          const read = yield* send(base, { cookie: owner.cookie }).pipe(
            Effect.flatMap(answerOf(DocumentView)),
          );
          expect(read.body).toMatchObject({ access: "manage", hasPlan: false });
          expect(read.body.current.spec).toBeNull();
          const saved = yield* post(
            base + "/revisions",
            { base: doc.current.prd, clientId: "save-" + doc.id, kind: "prd", markdown },
            owner.cookie,
          ).pipe(Effect.flatMap(answerOf(RevisionBody)));
          expect(saved.status).toBe(201);
          expect(saved.body.number).toBe(2);
          const exported = yield* send(base + "/export?kind=prd", { cookie: owner.cookie });
          expect(exported.headers.get("content-type")).toContain("text/markdown");
          const exportedText = yield* textOf(exported);
          expect(exportedText).toBe(markdown);
          const comment = yield* startThread(
            doc.id,
            saved.body.id,
            "A question about " + doc.title,
            owner.cookie,
          );
          const threads = yield* send(base + "/threads", { cookie: owner.cookie }).pipe(
            Effect.flatMap(answerOf(Schema.Array(ThreadView))),
          );
          expect(Array.map(threads.body, (thread) => thread.root)).toEqual([comment.thread]);
          const after = yield* send(base, { cookie: owner.cookie }).pipe(
            Effect.flatMap(answerOf(DocumentView)),
          );
          expect(after.body).toMatchObject({ hasPlan: false, markdown });
          expect(after.body.current.spec).toBeNull();
          const plan = yield* send(base + "/plan", { cookie: owner.cookie });
          expect(plan.status).toBe(404);
          return saved.body;
        });
      const writtenSaved = yield* walk({
        doc: written,
        markdown: "# Heron roadmap {#prd.heron-roadmap}\n\nWritten in the editor.\n",
      });
      yield* walk({
        doc: imported,
        markdown: "# Bittern budget {#prd.goal}\n\nEdited after the import.\n",
      });

      // No checkout was asked for, and nothing in the workspace says it was.
      const me = yield* send("/api/me", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Me)),
      );
      expect(
        Array.map(
          Array.filter(me.body.workspaces, (w) => w.id === team.id),
          (w) => w.plan,
        ),
      ).toEqual(["free"]);
      const afterwards = yield* billingRows([owner.workspaceId, team.id]);
      expect(afterwards).toEqual([0, 0, 0, 0]);
      expect(Array.map(me.body.workspaces, (w) => w.plan)).toEqual(["free", "free"]);

      // 4. A guest is invited to comment on the first PRD.
      const guest = yield* inviteCommenter(written.id, owner.cookie, "launch-guest");
      // 5. The guest comments on it, and cannot edit it.
      const guestBase = "/api/documents/" + written.id;
      const guestView = yield* send(guestBase, { cookie: guest.cookie }).pipe(
        Effect.flatMap(answerOf(DocumentView)),
      );
      expect(guestView.body.access).toBe("comment");
      const remark = yield* startThread(
        written.id,
        writtenSaved.id,
        "A guest's remark",
        guest.cookie,
      );
      expect(remark.author.principal).toEqual({ kind: "user", userId: guest.userId });
      const refusedEdit = yield* post(
        guestBase + "/revisions",
        { base: writtenSaved.id, clientId: "guest-edit", kind: "prd", markdown: "# Mine" },
        guest.cookie,
      );
      expect(refusedEdit.status).toBe(403);
      const ownerSees = yield* send(guestBase + "/threads", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Array(ThreadView))),
      );
      expect(ownerSees.body).toHaveLength(2);

      // ... and for the second PRD, each way of looking for it gives the answer a missing one gives.
      const hidden = "/api/documents/" + imported.id;
      const missing = "/api/documents/doc_000000000000";
      // The search asks for the hidden PRD's title, and for a title no PRD has.
      const lookups = (id: string, title: string) =>
        Effect.forEach(
          [
            send(id, { cookie: guest.cookie }),
            send(id + "/state", { cookie: guest.cookie }),
            send(id + "/live", { cookie: guest.cookie, upgrade: "websocket" }),
            send(`/api/workspaces/${team.id}/documents?q=${title}`, { cookie: guest.cookie }),
          ],
          (request) => Effect.flatMap(request, answered),
        );
      const real = yield* lookups(hidden, "Bittern");
      const unknown = yield* lookups(missing, "Nosuchtitle");
      expect(Array.map(real, (answer) => answer.status)).toEqual([404, 404, 404, 404]);
      expect(real).toEqual(unknown);
      const publicSearch = yield* send("/api/public/documents?q=Bittern", {
        cookie: guest.cookie,
      }).pipe(Effect.flatMap(answerOf(Schema.Array(PublicEntry))));
      expect(publicSearch.body).toEqual([]);
      const guestMe = yield* send("/api/me", { cookie: guest.cookie }).pipe(
        Effect.flatMap(answerOf(Me)),
      );
      expect(Array.map(guestMe.body.sharedWithMe, (shared) => shared.id)).toEqual([written.id]);
      const everything = yield* Effect.forEach(
        [guestMe.body.sharedWithMe, guestMe.body.workspaces],
        (list) => Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(list),
      );
      expect(Array.some(everything, String.includes(imported.id))).toBe(false);
      expect(Array.some(everything, String.includes("Bittern"))).toBe(false);
      // The whole of the answer, not only what `Me` keeps.
      const wire = yield* send("/api/me", { cookie: guest.cookie }).pipe(Effect.flatMap(textOf));
      expect(
        Array.filter([imported.id, "Bittern", "Imported from a file"], (word) =>
          String.includes(word)(wire),
        ),
      ).toEqual([]);
    }),
);

const SHA = String.repeat(20)("5e");
const SESSION = "s_launchsentinel";

/** A plan with one task whose commit has a SHA, a session and a subject that no public reader may see. */
const planWith = (tasks: ReadonlyArray<unknown>) => ({ ...snapshot, tasks });
const task = {
  branch: "demo/01-build-the-heron-nest",
  commits: [
    {
      files: ["packages/secret/launch-sentinel.ts"],
      parents: [],
      sections: [],
      session: SESSION,
      sha: SHA,
      subject: "Hidden commit subject",
    },
  ],
  dependsOn: [],
  events: [],
  files: ["packages/secret/launch-sentinel.ts"],
  gate: { reasons: [], required: false },
  humanGate: { reasons: [], required: false },
  id: "t1",
  model: "builder",
  parent: null,
  prdSections: ["prd.goal"],
  reasoning: "high",
  sessions: [SESSION],
  specSections: ["spec.goal"],
  status: "done",
  title: "Build the heron nest",
  waiting: false,
  worktree: null,
};

// Flow 2, `spec.hosted-launch.launch-acceptance`: a public PRD, a signed-out visitor, then private again.
it.effect(
  "a signed-out visitor opens and finds a public PRD, and after it is private the same reload shows nothing",
  () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("public-owner"));
      const workspace = owner.workspaceId;
      // 1. A public PRD links to a private PRD, has an earlier revision, and carries a plan with commits.
      const target = yield* createDocument(workspace, owner.cookie, {
        clientId: "private-target",
        markdown: "# Goal {#prd.goal}\n\nThe private Nightjar plan.\n",
        title: "Nightjar private plan",
      });
      const source = yield* createDocument(workspace, owner.cookie, {
        clientId: "public-source",
        markdown: `# Heron plan\n\nFirst draft says Lapwing.\n\n[Read more](doc:${target.id}#prd.goal)\n`,
      });
      const base = "/api/documents/" + source.id;
      const edited = yield* post(
        base + "/revisions",
        {
          base: source.current.prd,
          clientId: "second-draft",
          kind: "prd",
          markdown: `# Heron plan\n\nSecond draft says Plover.\n\n[Read more](doc:${target.id}#prd.goal)\n`,
        },
        owner.cookie,
      ).pipe(Effect.flatMap(answerOf(RevisionBody)));
      expect(edited.status).toBe(201);
      const uploaded = yield* post(
        base + "/plan",
        {
          clientId: "plan",
          manifestHash: String.repeat(64)("a"),
          snapshot: planWith([task]),
          source: null,
        },
        owner.cookie,
      );
      expect(uploaded.status).toBe(200);
      const published = yield* call("PATCH", base + "/visibility", owner.cookie, {
        acknowledged: true,
        visibility: "public",
      });
      expect(published.status).toBe(204);

      const url = `/w/${workspace}/d/${source.id}-heron-plan`;
      const secrets = [
        "Nightjar",
        "Lapwing",
        "Hidden commit subject",
        "launch-sentinel",
        SHA,
        SESSION,
        source.current.prd,
      ];
      /** Every place a signed-out visitor could be shown something of the PRD, as text. */
      const surfaces = Effect.forEach(
        [
          url,
          base + "/links",
          base + "/backlinks",
          base + "/state",
          base + "/plan",
          base + "/revisions?kind=prd",
          base + "/revisions/" + source.current.prd,
          base + "/export?revision=" + source.current.prd,
          "/explore?q=heron",
          "/api/public/documents?q=heron",
        ],
        (route) =>
          Effect.map(Effect.flatMap(send(route), answered), (answer) => ({ route, ...answer })),
      );
      const leaks = (seen: ReadonlyArray<{ readonly route: string; readonly body: string }>) =>
        Array.flatMap(seen, ({ body, route }) =>
          Array.map(
            Array.filter(secrets, (secret) => String.includes(secret)(body)),
            (secret) => ({ route, secret }),
          ),
        );

      // 2. The visitor gets the page with its title and `og:` tags, and finds it in `/explore`.
      const page = yield* send(url);
      expect(page.status).toBe(200);
      const html = yield* textOf(page);
      expect(html).toContain("<title>Heron plan</title>");
      expect(html).toContain('property="og:title" content="Heron plan"');
      expect(html).toContain('property="og:image"');
      expect(html).toContain("Second draft says Plover.");
      const explore = yield* send("/explore?q=heron").pipe(Effect.flatMap(textOf));
      expect(explore).toContain(source.id);
      // Discovery finds it by what it says now, and not by what an earlier revision said.
      const byNow = yield* send("/api/public/documents?q=plover").pipe(Effect.flatMap(textOf));
      const byBefore = yield* send("/api/public/documents?q=lapwing").pipe(Effect.flatMap(textOf));
      const exploreBefore = yield* send("/explore?q=lapwing").pipe(Effect.flatMap(textOf));
      expect([
        String.includes(source.id)(byNow),
        String.includes(source.id)(byBefore),
        String.includes(source.id)(exploreBefore),
      ]).toEqual([true, false, false]);

      // 3. Neither the page nor `links` shows the private PRD's title, the earlier revision, a commit or a session.
      const open = yield* surfaces;
      // Each surface answers, so a missing secret is not a missing page; the earlier revision alone is refused.
      expect(Array.map(open, ({ status }) => status)).toEqual([
        200, 200, 200, 200, 200, 404, 404, 404, 200, 200,
      ]);
      expect(leaks(open)).toEqual([]);
      const links = yield* send(base + "/links").pipe(
        Effect.flatMap(answerOf(Schema.Array(ResolvedLink))),
      );
      expect(links.body).toEqual([{ href: `doc:${target.id}#prd.goal`, state: "unavailable" }]);
      const plan = yield* send(base + "/plan");
      expect(plan.status).toBe(200);
      const publicPlan = yield* textOf(plan);
      expect(publicPlan).toContain("Build the heron nest");
      const earlier = yield* send(base + "/revisions/" + source.current.prd);
      expect(earlier.status).toBe(404);

      // 4. After the PRD is made private, the same visitor's reload is "Not available" and the PRD
      //    leaves discovery.
      const withdrawn = yield* call("PATCH", base + "/visibility", owner.cookie, {
        visibility: "private",
      });
      expect(withdrawn.status).toBe(204);
      const reload = yield* send(url);
      expect(reload.status).toBe(404);
      const gone = yield* textOf(reload);
      expect(gone).toContain("<title>Not available</title>");
      expect(gone).toContain("noindex");
      expect(gone).not.toContain("og:");
      expect(gone).not.toContain("Heron plan");
      expect(gone).not.toContain("Plover");
      const closed = yield* surfaces;
      expect(leaks(closed)).toEqual([]);
      expect(Array.filter(closed, ({ body }) => String.includes(source.id)(body))).toEqual([]);
      expect(Array.map(closed, ({ status }) => status)).toEqual([
        404, 404, 404, 404, 404, 404, 404, 404, 200, 200,
      ]);
      const listed = yield* send("/api/public/documents?q=heron").pipe(
        Effect.flatMap(answerOf(Schema.Array(PublicEntry))),
      );
      expect(listed.body).toEqual([]);
      // The owner still has everything.
      const mine = yield* send(base + "/revisions?kind=prd", { cookie: owner.cookie }).pipe(
        Effect.flatMap(answerOf(Schema.Array(Revision))),
      );
      expect(mine.body).toHaveLength(2);
    }),
);
