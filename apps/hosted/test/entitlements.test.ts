import {
  Dimension,
  DocumentId,
  Entitlements,
  LimitReached,
  Me,
  NotFound,
  Principal,
  Unauthenticated,
  UserId,
  newId,
  randomId,
  type WorkspaceId,
} from "@prddd/contract/hosted";
import { expect, layer } from "@effect/vitest";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Number,
  Option,
  Record,
  Redacted,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpRouter } from "effect/http";
import { SqlClient, SqlSchema } from "effect/sql";

import { AccountSettings, SettingsInvalid } from "../src/auth.ts";
import {
  adjust,
  documentDimensions,
  release,
  reserve,
  withReservation,
} from "../src/entitlements.ts";
import { HostedEnv } from "../src/env.ts";
import { authorize, loadFacts } from "../src/facts.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Stripe } from "stripe";
import { BillingStripe } from "../src/billing/stripe.ts";
import { Routes, RoutesWithBilling } from "../src/http/routes.ts";
import { Mailer, type Mail } from "../src/mailer.ts";
import { PlanSettings, Plans } from "../src/plans.ts";
import { SECRET_BYTES, agentToken, secretHashOf } from "../src/principal.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

const origin = "https://hosted.test";

// The Worker's routes and services over the test bindings, whose `PLANS` is the spec's fixture:
// free is 3 members, 3 PRDs, 3 private PRDs, any number of public ones and 5 guests a PRD.
const outbox = Ref.makeUnsafe<ReadonlyArray<Mail>>([]);
const servicesFor = (bindings: typeof env) => {
  const base = HostedEnv.layer(bindings);
  const settings = AccountSettings.layer.pipe(Layer.provide(base));
  return Layer.mergeAll(
    base,
    settings,
    PlanSettings.layer.pipe(Layer.provide(Layer.merge(base, settings))),
    Mailer.test(outbox),
    Digest.layerWebCrypto,
  );
};
const services = servicesFor(env);
const webFor = (bindings: typeof env) =>
  HttpRouter.toWebHandler(
    Routes.pipe(Layer.provide(servicesFor(bindings)), Layer.provide(ReportedFailures)),
  );
const web = webFor(env);
const selfHosted = webFor(Struct.assign(env, { PRDDD_BILLING: "off", PLANS: "" }));

const migrate = Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));

const send = (path: string, headers: Record<string, string> = {}, handler = web) =>
  Effect.promise(() => handler.handler(new Request(`${origin}${path}`, { headers })));

/** A fresh address for each sign-up, so tests that share the database never share a person. */
const address = (name: string) => `${name}-${randomId("t")}@example.test`;

/** A JSON `POST` to `path`. */
const post = (path: string, body: unknown) =>
  Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(body).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(() =>
        web.handler(
          new Request(`${origin}${path}`, {
            body: text,
            headers: { "content-type": "application/json", origin },
            method: "POST",
          }),
        ),
      ),
    ),
  );

/** A response's status and its JSON body decoded with `schema`. */
const answer = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Effect.fn("answer")(function* (response: Response) {
    const body = yield* Effect.promise(() => response.json());
    return { status: response.status, body: yield* Schema.decodeUnknownEffect(schema)(body) };
  });

/** Signs `email` in with a magic link and returns the session's cookie and the person's IDs. */
const signIn = Effect.fn("signIn")(function* (email: string) {
  yield* post("/api/auth/sign-in/magic-link", { callbackURL: "/", email });
  const sent = yield* Ref.get(outbox);
  const mail = yield* Effect.fromOption(Array.last(sent));
  const link = yield* Effect.fromOption(
    Array.findFirst(
      String.split(mail.text, "\n"),
      String.startsWith(`${origin}/api/auth/magic-link/verify`),
    ),
  );
  const opened = yield* Effect.promise(() => web.handler(new Request(link)));
  const cookie = Array.join(
    Array.map(opened.headers.getSetCookie(), (each) => Array.headNonEmpty(String.split(each, ";"))),
    "; ",
  );
  const me = yield* Effect.flatMap(send("/api/me", { cookie }), answer(Me));
  const personal = yield* Effect.fromOption(Array.head(me.body.workspaces));
  return { cookie, userId: me.body.user.id, workspaceId: personal.id };
});

const at = "2026-11-28T00:00:00.000Z";

/** Writes a document's row, as creating a PRD will; the reservation is the caller's. */
const insertDocument = Effect.fn("insertDocument")(function* (
  workspaceId: WorkspaceId,
  createdBy: UserId,
) {
  const sql = yield* SqlClient.SqlClient;
  const id = yield* newId.document;
  yield* sql`insert into documents (id, workspace_id, title, visibility, member_access, current_prd, created_by, created_at, updated_at)
    values (${id}, ${workspaceId}, 'Launch', 'private', 'edit', ${randomId("rev")}, ${createdBy}, ${at}, ${at})`;
  return id;
});

/** Creates a private document under its reservation, as `POST /api/documents` will. */
const createPrivate = (workspaceId: WorkspaceId, createdBy: UserId) =>
  insertDocument(workspaceId, createdBy).pipe(
    withReservation(workspaceId, documentDimensions("private")),
  );

const Usage = Entitlements.fields.usage;

/** The workspace's usage row, read back from D1. */
const usageOf = Effect.fn("usageOf")(function* (workspaceId: WorkspaceId) {
  const sql = yield* SqlClient.SqlClient;
  const find = SqlSchema.findOne({
    Request: Schema.String,
    Result: Usage,
    execute: (id) => sql`
      select members, prds, private_prds as "privatePrds", public_prds as "publicPrds"
      from usage where workspace_id = ${id}`,
  });
  return yield* find(workspaceId);
});

/** The workspace's documents and their visibility. */
const documentsOf = Effect.fn("documentsOf")(function* (workspaceId: WorkspaceId) {
  const sql = yield* SqlClient.SqlClient;
  const find = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ id: DocumentId, visibility: Schema.Literals(["private", "public"]) }),
    execute: (id) => sql`select id, visibility from documents where workspace_id = ${id}`,
  });
  return yield* find(workspaceId);
});

/** A usage row for a workspace that has nothing else, at `usage`. */
const addUsage = Effect.fn("addUsage")(function* (usage: typeof Usage.Type) {
  const sql = yield* SqlClient.SqlClient;
  const id = yield* newId.workspace;
  yield* sql`insert into usage (workspace_id, members, prds, private_prds, public_prds)
    values (${id}, ${usage.members}, ${usage.prds}, ${usage.privatePrds}, ${usage.publicPrds})`;
  return id;
});

/** The fixture's plans with some of the free plan's limits replaced. */
const fixtureWith = Effect.fn("fixtureWith")(function* (limits: {
  readonly prds: number | null;
  readonly privatePrds: number | null;
  readonly publicPrds: number | null;
}) {
  const settings = yield* PlanSettings;
  const plans = yield* Effect.fromOption(
    Option.liftPredicate(settings, (each) => each.billing === "managed").pipe(
      Option.map((each) => each.plans),
    ),
  );
  return PlanSettings.of({
    billing: "managed",
    plans: Struct.evolve(plans, { free: (free) => Struct.assign(free, limits) }),
  });
});

const isLimitReached = Schema.is(LimitReached);
const isSettingsInvalid = Schema.is(SettingsInvalid);

/** What an exit is, as data: `ok`, a refusal's code and dimension, or `failed`. */
const refusalOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.match(exit, {
    onFailure: (cause) =>
      Option.match(Option.filter(Cause.findErrorOption(cause), isLimitReached), {
        onNone: () => "failed",
        onSome: (error) => `${error.code}:${error.dimension}`,
      }),
    onSuccess: () => "ok",
  });

layer(services)("entitlements", (it) => {
  it.effect("only owners can start checkout, reuse it, and access the billing portal", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("billing-owner"));
      const visitor = yield* signIn(address("billing-visitor"));
      const { workspaceId } = owner;
      const calls: string[] = [];
      let rejectCheckout = true;
      const stripe = new Stripe("sk_test_fixture", {
        httpClient: Stripe.createFetchHttpClient(async (request, init) => {
          calls.push(globalThis.String(request));
          if (String.includes("/billing_portal/sessions")(globalThis.String(request)))
            return Response.json({ url: "https://billing.stripe.test/portal" });
          if (String.endsWith("/expire")(globalThis.String(request)))
            return Response.json({ id: "cs_test_billing", status: "expired" });
          if (init?.method === "POST") {
            if (rejectCheckout) {
              rejectCheckout = false;
              return Response.json(
                {
                  error: {
                    type: "invalid_request_error",
                    code: "resource_missing",
                    message: "The fixture price is inactive.",
                  },
                },
                { status: 400 },
              );
            }
            const fields = new URLSearchParams(globalThis.String(init.body));
            expect(fields.get("mode")).toBe("subscription");
            expect(fields.get("subscription_data[metadata][workspace_id]")).toBe(workspaceId);
            expect(fields.get("line_items[0][quantity]")).toBe("5");
          }
          return Response.json({
            id: "cs_test_billing",
            status: "open",
            url: "https://checkout.stripe.test/fixture",
          });
        }),
      });
      const handler = HttpRouter.toWebHandler(
        RoutesWithBilling.pipe(
          Layer.provide(
            Layer.succeed(BillingStripe, { client: () => stripe, signingSecret: "whsec_fixture" }),
          ),
          Layer.provide(services),
          Layer.provide(ReportedFailures),
        ),
      );
      const request = (route: string, cookie: string, seats: number = 5, server = handler) =>
        Effect.promise(() =>
          server.handler(
            new Request(`${origin}/api/workspaces/${workspaceId}/billing/${route}`, {
              method: "POST",
              headers: { cookie, origin, "content-type": "application/json" },
              ...(route === "checkout"
                ? {
                    body: Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))({
                      plan: "team",
                      seats,
                    }),
                  }
                : {}),
            }),
          ),
        );
      const sql = yield* SqlClient.SqlClient;
      yield* sql`update usage set members=2 where workspace_id=${workspaceId}`;
      const unavailable = yield* request("checkout", owner.cookie, 5, selfHosted);
      expect(unavailable.status).toBe(404);
      const outsider = yield* request("checkout", visitor.cookie);
      expect(outsider.status).toBe(404);
      const insufficient = yield* request("checkout", owner.cookie, 1);
      expect(insufficient.status).toBe(400);
      const noCustomer = yield* request("portal", owner.cookie);
      expect(noCustomer.status).toBe(400);
      const unavailableCalls = Array.length(calls);
      expect(unavailableCalls).toBe(0);
      const rejected = yield* request("checkout", owner.cookie);
      expect(rejected.status).toBe(400);
      const checkout = yield* request("checkout", owner.cookie);
      expect(checkout.status).toBe(200);
      const checkoutBody = yield* Effect.promise(() => checkout.json());
      expect(checkoutBody).toEqual({ url: "https://checkout.stripe.test/fixture" });
      const again = yield* request("checkout", owner.cookie);
      expect(again.status).toBe(200);
      expect(Array.last(calls)).toEqual(
        Option.some("https://api.stripe.com/v1/checkout/sessions/cs_test_billing"),
      );
      const resized = yield* request("checkout", owner.cookie, 6);
      expect(resized.status).toBe(400);
      expect(Array.last(calls)).toEqual(
        Option.some("https://api.stripe.com/v1/checkout/sessions/cs_test_billing/expire"),
      );

      yield* sql`insert into subscriptions(workspace_id,plan,status,customer,subscription,seats,period_end,cancel_at_period_end,grace_ends_at,stripe_created,stripe_updated,revision,grace_confirmed) values(${workspaceId},'team','active','cus_test','sub_test',5,'2027-01-01',0,null,1,1,1,0)`;
      const portal = yield* request("portal", owner.cookie);
      expect(portal.status).toBe(200);
      const portalBody = yield* Effect.promise(() => portal.json());
      expect(portalBody).toEqual({ url: "https://billing.stripe.test/portal" });
      yield* Effect.promise(() => handler.dispose());
    }),
  );

  it.effect.prop(
    "concurrent reservations against a limit of N give exactly N successes",
    [
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
      // `Array.makeBy` makes at least one.
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 })),
    ],
    ([limit, requests]) =>
      Effect.gen(function* () {
        yield* migrate;
        const workspace = yield* addUsage({ members: 1, prds: 0, privatePrds: 0, publicPrds: 0 });
        const plans = yield* fixtureWith({ privatePrds: 3, prds: limit, publicPrds: null });
        const exits = yield* Effect.forEach(
          Array.makeBy(requests, () => Effect.exit(reserve(workspace, ["prds"]))),
          (each) => each,
          { concurrency: "unbounded" },
        ).pipe(Effect.provideService(PlanSettings, plans));
        const granted = Number.min(limit, requests);
        const outcomes = Array.map(exits, refusalOf);
        expect([
          Array.length(Array.filter(outcomes, (each) => each === "ok")),
          Array.length(Array.filter(outcomes, (each) => each === "limit-reached:prds")),
        ]).toEqual([granted, requests - granted]);
        const usage = yield* usageOf(workspace);
        expect(usage.prds).toBe(granted);
      }),
    { arbitrary: { runs: 10 } },
  );

  it.effect(
    "20 concurrent creates at a limit of 3 make 3 documents and 17 limit-reached errors",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        const owner = yield* signIn(address("owner"));
        const exits = yield* Effect.forEach(
          Array.makeBy(20, () => Effect.exit(createPrivate(owner.workspaceId, owner.userId))),
          (each) => each,
          { concurrency: "unbounded" },
        );
        const outcomes = Array.map(exits, refusalOf);
        expect([
          Array.length(Array.filter(outcomes, (each) => each === "ok")),
          Array.length(Array.filter(outcomes, (each) => each === "limit-reached:prds")),
        ]).toEqual([3, 17]);
        const documents = yield* documentsOf(owner.workspaceId);
        const usage = yield* usageOf(owner.workspaceId);
        expect(Array.length(documents)).toBe(3);
        expect(usage).toEqual({
          members: 1,
          privatePrds: 3,
          prds: 3,
          publicPrds: 0,
        });
      }),
  );

  it.effect("a refusal names the dimension, the plan, the counts and the upgrade URL", () =>
    Effect.gen(function* () {
      yield* migrate;
      const workspace = yield* addUsage({ members: 3, prds: 1, privatePrds: 1, publicPrds: 0 });
      const refused = yield* Effect.flip(reserve(workspace, ["members"]));
      const { allowed, code, dimension, message, plan, upgradeUrl, used } = refused;
      expect({ allowed, code, dimension, message, plan, upgradeUrl, used }).toEqual({
        allowed: 3,
        code: "limit-reached",
        dimension: "members",
        message: "This workspace has 3 of 3 members on the free plan.",
        plan: "free",
        upgradeUrl: `${origin}/settings/w/${workspace}/billing`,
        used: 3,
      });
    }),
  );

  it.effect("a create whose write fails gives its reservation back", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const failed = yield* Effect.exit(
        Effect.fail("the write failed").pipe(
          withReservation(owner.workspaceId, documentDimensions("private")),
        ),
      );
      const usage = yield* usageOf(owner.workspaceId);
      expect([Exit.isFailure(failed), usage]).toEqual([
        true,
        { members: 1, privatePrds: 0, prds: 0, publicPrds: 0 },
      ]);
    }),
  );

  it.effect.prop(
    "releasing never takes usage below zero",
    [Usage, Schema.Array(Dimension)],
    ([usage, dimensions]) =>
      Effect.gen(function* () {
        yield* migrate;
        const workspace = yield* addUsage(usage);
        yield* release(workspace, dimensions);
        yield* release(workspace, dimensions);
        const after = yield* usageOf(workspace);
        expect(after).toEqual(
          Record.map(usage, (count, dimension) =>
            Number.max(0, count - (Array.contains(dimensions, dimension) ? 2 : 0)),
          ),
        );
      }),
    { arbitrary: { runs: 10 } },
  );

  it.effect("moving a document between private and public is one change or none", () =>
    Effect.gen(function* () {
      yield* migrate;
      const workspace = yield* addUsage({ members: 1, prds: 4, privatePrds: 2, publicPrds: 2 });
      // Private has room, so the public one moves there; at the private limit, moving back fails.
      yield* adjust(workspace, { release: ["publicPrds"], reserve: ["privatePrds"] });
      const moved = yield* usageOf(workspace);
      const refused = yield* Effect.exit(
        adjust(workspace, { release: ["publicPrds"], reserve: ["privatePrds"] }),
      );
      const after = yield* usageOf(workspace);
      expect([moved, refusalOf(refused), after]).toEqual([
        { members: 1, privatePrds: 3, prds: 4, publicPrds: 1 },
        "limit-reached:privatePrds",
        { members: 1, privatePrds: 3, prds: 4, publicPrds: 1 },
      ]);
    }),
  );

  it.effect("a move is refused only by the dimension it adds to", () =>
    Effect.gen(function* () {
      yield* migrate;
      const workspace = yield* addUsage({ members: 1, prds: 3, privatePrds: 1, publicPrds: 2 });
      const plans = yield* fixtureWith({ privatePrds: 3, prds: 3, publicPrds: 2 });
      const move = (from: "private" | "public", to: "private" | "public") =>
        Effect.exit(
          adjust(workspace, {
            release: documentDimensions(from),
            reserve: documentDimensions(to),
          }),
        ).pipe(Effect.provideService(PlanSettings, plans));
      // `prds` is at its limit, but a move leaves it as it is.
      const toPublic = yield* move("private", "public");
      const toPrivate = yield* move("public", "private");
      const usage = yield* usageOf(workspace);
      expect([refusalOf(toPublic), refusalOf(toPrivate), usage]).toEqual([
        "limit-reached:publicPrds",
        "ok",
        { members: 1, privatePrds: 2, prds: 3, publicPrds: 1 },
      ]);
    }),
  );

  it.effect("an interrupted create finishes its write and keeps its reservation", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const reserved = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      const create = yield* Effect.forkChild(
        Effect.andThen(
          Effect.andThen(Deferred.succeed(reserved, undefined), Deferred.await(gate)),
          insertDocument(owner.workspaceId, owner.userId),
        ).pipe(withReservation(owner.workspaceId, documentDimensions("private"))),
      );
      yield* Deferred.await(reserved);
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(create));
      // The interruption reaches the create while it waits, before its write starts.
      yield* Effect.repeat(Effect.yieldNow, { times: 10 });
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(interrupting);
      const documents = yield* documentsOf(owner.workspaceId);
      const usage = yield* usageOf(owner.workspaceId);
      expect([Array.length(documents), usage.prds, usage.privatePrds]).toEqual([1, 1, 1]);
    }),
  );

  it.effect("a guest's grant and invitation leave members as they were", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const documentId = yield* insertDocument(owner.workspaceId, owner.userId);
      const sql = yield* SqlClient.SqlClient;
      const path = `/api/workspaces/${owner.workspaceId}/entitlements`;
      const before = yield* Effect.flatMap(
        send(path, { cookie: owner.cookie }),
        answer(Entitlements),
      );
      // What sharing with a guest writes: a grant to someone outside the workspace, and an invitation.
      yield* sql`insert into document_grants values (${documentId}, ${randomId("u")}, 'comment', ${owner.userId}, ${at})`;
      yield* sql`insert into document_invitations (id, workspace_id, document_id, email, access, token_hash, invited_by, expires_at, status)
        values (${randomId("inv")}, ${owner.workspaceId}, ${documentId}, ${address("guest")}, 'read', ${randomId("h")}, ${owner.userId}, ${at}, 'pending')`;
      const after = yield* Effect.flatMap(
        send(path, { cookie: owner.cookie }),
        answer(Entitlements),
      );
      const usage = yield* usageOf(owner.workspaceId);
      expect([before.body.usage, after.body.usage, usage]).toEqual(
        Array.replicate({ members: 1, privatePrds: 0, prds: 0, publicPrds: 0 }, 3),
      );
    }),
  );

  it.effect(
    "lowering a workspace with five private PRDs keeps all five and refuses a sixth naming prds",
    () =>
      Effect.gen(function* () {
        yield* migrate;
        const owner = yield* signIn(address("owner"));
        // Five private PRDs made on a plan with room for ten, then the fixture's free plan again.
        const roomy = yield* fixtureWith({ privatePrds: 10, prds: 10, publicPrds: null });
        const made = yield* Effect.forEach(
          Array.makeBy(5, () => owner),
          (each) =>
            createPrivate(each.workspaceId, each.userId).pipe(
              Effect.provideService(PlanSettings, roomy),
            ),
        );
        const entitlements = yield* Effect.flatMap(
          send(`/api/workspaces/${owner.workspaceId}/entitlements`, { cookie: owner.cookie }),
          answer(Entitlements),
        );
        const sixth = yield* Effect.exit(createPrivate(owner.workspaceId, owner.userId));
        const documents = yield* documentsOf(owner.workspaceId);
        expect([entitlements.status, entitlements.body.overLimit, refusalOf(sixth)]).toEqual([
          200,
          ["prds", "privatePrds"],
          "limit-reached:prds",
        ]);
        expect(
          Array.sort(
            Array.map(documents, (each) => each.id),
            String.Order,
          ),
        ).toEqual(Array.sort(made, String.Order));
        expect(Array.every(documents, (each) => each.visibility === "private")).toBe(true);
        // Editing and export are the policy's, which never reads entitlements.
        const principal: Principal = { kind: "user", userId: owner.userId };
        const allowed = yield* Effect.forEach(made, (documentId) =>
          Effect.flatMap(
            loadFacts(principal, { document: documentId, thread: null, workspace: null }),
            ({ facts }) =>
              Effect.all([
                Effect.exit(authorize(facts, { _tag: "document.edit" })),
                Effect.exit(authorize(facts, { _tag: "document.export" })),
              ]),
          ),
        );
        const usage = yield* usageOf(owner.workspaceId);
        expect(Array.every(Array.flatten(allowed), Exit.isSuccess)).toBe(true);
        expect(usage).toEqual({
          members: 1,
          privatePrds: 5,
          prds: 5,
          publicPrds: 0,
        });
      }),
  );

  it.effect("a member reads the entitlements; a non-member gets a missing workspace's 404", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const outsider = yield* signIn(address("outsider"));
      const path = `/api/workspaces/${owner.workspaceId}/entitlements`;
      const read = yield* Effect.flatMap(
        send(path, { cookie: owner.cookie }),
        answer(Entitlements),
      );
      const encoded = yield* Schema.encodeEffect(Entitlements)(read.body);
      const missing = yield* newId.workspace;
      const refusals = yield* Effect.forEach(
        [
          send(path, { cookie: outsider.cookie }),
          send(path),
          send(`/api/workspaces/${missing}/entitlements`, { cookie: outsider.cookie }),
        ],
        (each) => Effect.flatMap(each, answer(NotFound)),
      );
      expect([read.status, encoded]).toEqual([
        200,
        {
          billing: "managed",
          graceEndsAt: null,
          limits: { guestsPerPrd: 5, members: 3, privatePrds: 3, prds: 3, publicPrds: null },
          overLimit: [],
          plan: "free",
          status: "free",
          usage: { members: 1, privatePrds: 0, prds: 0, publicPrds: 0 },
        },
      ]);
      expect(Array.map(refusals, ({ status, body }) => [status, body.message])).toEqual(
        Array.replicate([404, "No such workspace."], 3),
      );
    }),
  );

  it.effect("a revoked agent token is refused on the entitlements route", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const sql = yield* SqlClient.SqlClient;
      const id = yield* newId.agent;
      const secret = SecureRandom.randomBytesUnsafe(SECRET_BYTES);
      const hash = yield* secretHashOf(secret);
      const documentId = yield* insertDocument(owner.workspaceId, owner.userId);
      const scope = `{"actions":["read"],"documents":["${documentId}"]}`;
      yield* sql`insert into agents (id, workspace_id, name, for_user, scope, token_hash, created_at, revoked_at)
        values (${id}, ${owner.workspaceId}, 'Builder', ${owner.userId}, ${scope}, ${hash}, ${at}, ${at})`;
      const response = yield* send(`/api/workspaces/${owner.workspaceId}/entitlements`, {
        authorization: `Bearer ${Redacted.value(agentToken(id, secret))}`,
      });
      const refused = yield* answer(Unauthenticated)(response);
      expect([refused.status, refused.body.message]).toEqual([
        401,
        "This agent's credential was revoked or is unknown.",
      ]);
    }),
  );

  it.effect("with billing off a workspace is self-hosted, with every limit null", () =>
    Effect.gen(function* () {
      yield* migrate;
      const owner = yield* signIn(address("owner"));
      const read = yield* Effect.flatMap(
        send(
          `/api/workspaces/${owner.workspaceId}/entitlements`,
          { cookie: owner.cookie },
          selfHosted,
        ),
        answer(Entitlements),
      );
      expect([read.body.plan, read.body.billing, read.body.limits]).toEqual([
        "self-hosted",
        "off",
        { guestsPerPrd: null, members: null, privatePrds: null, prds: null, publicPrds: null },
      ]);
    }),
  );

  it.effect("a malformed PLANS binding fails at startup, naming the field", () =>
    Effect.gen(function* () {
      const fixture = yield* Schema.decodeEffect(Schema.fromJsonString(Plans))(env.PLANS);
      const encode = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
      const negative = yield* encode(
        Struct.evolve(fixture, { free: (free) => Struct.assign(free, { members: -1 }) }),
      );
      const noPrice = yield* encode({
        free: fixture.free,
        graceDays: 7,
        paid: [{ limits: fixture.free, name: "team" }],
      });
      const startup = (bindings: { readonly PLANS: string }) =>
        Effect.flip(
          Effect.service(PlanSettings).pipe(
            Effect.provide(servicesFor(Struct.assign(env, bindings)), { local: true }),
          ),
        );
      const failures = yield* Effect.forEach(
        [{ PLANS: negative }, { PLANS: noPrice }, { PLANS: "" }],
        startup,
      );
      const off = yield* Effect.service(PlanSettings).pipe(
        Effect.provide(servicesFor(Struct.assign(env, { PRDDD_BILLING: "off", PLANS: "{" })), {
          local: true,
        }),
      );
      expect(Array.map(failures, isSettingsInvalid)).toEqual(Array.replicate(true, 3));
      const [first, second, third] = Array.map(failures, (each) => each.message);
      expect([first, second, third]).toEqual([
        expect.stringContaining('["free"]["members"]'),
        expect.stringContaining('["paid"][0]["priceId"]'),
        "PLANS is unset; managed billing needs the plans.",
      ]);
      expect(off).toEqual({ billing: "off" });
    }),
  );
});
