import {
  Dimension,
  Entitlements,
  LimitReached,
  Limits,
  WorkspaceId,
  type Document,
} from "@prddd/contract/hosted";
import { D1Client } from "@effect/sql-d1";
import { Array, Effect, Match, Option, Record, Schema } from "effect";
import { SqlSchema } from "effect/sql";

import { AccountSettings } from "./auth.ts";
import { type PlanSettings, planOfWorkspace, unlimited } from "./plans.ts";

// A workspace's usage against its plan's limits (spec.hosted-launch.entitlements). A reservation is
// one conditional update of the `usage` row: D1 runs writes one at a time, so of two requests racing
// for the last unit one changes the row and the other finds the limit. Policy never reads this.

/** A workspace's count in each dimension. */
const Usage = Entitlements.fields.usage;
type Usage = typeof Usage.Type;

/** What a change does to each dimension: `1` reserves one, `-1` releases one, `0` leaves it. */
const UsageChange = Schema.Struct({
  change: Schema.Record(Dimension, Schema.Int),
  limits: Limits,
  workspace: WorkspaceId,
});

/** How a refusal names a dimension. */
const labels: Record<Dimension, string> = {
  members: "members",
  privatePrds: "private PRDs",
  prds: "PRDs",
  publicPrds: "public PRDs",
};

/** The usage row's queries, read and written through `Usage`. A failed query is a defect. */
const usageQueries = Effect.map(Effect.service(D1Client.D1Client), (sql) => ({
  /**
   * Applies a change in one statement. It changes the row only when every dimension it reserves is
   * under its limit, takes no count below zero, and returns the row as it now is.
   */
  change: SqlSchema.findOneOption({
    Request: UsageChange,
    Result: Usage,
    execute: ({ change, limits, workspace }) => sql`
      update usage set
        members = max(members + ${change.members}, 0),
        prds = max(prds + ${change.prds}, 0),
        private_prds = max(private_prds + ${change.privatePrds}, 0),
        public_prds = max(public_prds + ${change.publicPrds}, 0)
      where workspace_id = ${workspace}
        and (${change.members} < 1 or ${limits.members} is null or members < ${limits.members})
        and (${change.prds} < 1 or ${limits.prds} is null or prds < ${limits.prds})
        and (${change.privatePrds} < 1 or ${limits.privatePrds} is null
          or private_prds < ${limits.privatePrds})
        and (${change.publicPrds} < 1 or ${limits.publicPrds} is null
          or public_prds < ${limits.publicPrds})
      returning members, prds, private_prds as "privatePrds", public_prds as "publicPrds"`,
  }),
  usage: SqlSchema.findOneOption({
    Request: WorkspaceId,
    Result: Usage,
    execute: (workspace) => sql`
      select members, prds, private_prds as "privatePrds", public_prds as "publicPrds"
      from usage where workspace_id = ${workspace}`,
  }),
}));

/** The change that reserves one of each of `reserved` and releases one of each of `released`. */
const changeOf = (reserved: ReadonlyArray<Dimension>, released: ReadonlyArray<Dimension>) =>
  Record.map(
    { members: 0, privatePrds: 0, prds: 0, publicPrds: 0 } satisfies Usage,
    (_, dimension) =>
      (Array.contains(reserved, dimension) ? 1 : 0) - (Array.contains(released, dimension) ? 1 : 0),
  );

/** Every dimension whose usage is above its allowance, as after a plan was lowered. */
export const overLimitOf = (limits: Limits, usage: Usage): ReadonlyArray<Dimension> =>
  Array.filter(Dimension.literals, (dimension) =>
    Option.exists(Option.fromNullOr(limits[dimension]), (allowed) => usage[dimension] > allowed),
  );

/** The dimensions a document counts in: `prds`, and `privatePrds` or `publicPrds`. */
export const documentDimensions = (
  visibility: Document["visibility"],
): Array.NonEmptyReadonlyArray<Dimension> =>
  Match.value(visibility).pipe(
    Match.when("private", () => ["prds", "privatePrds"] as const),
    Match.when("public", () => ["prds", "publicPrds"] as const),
    Match.exhaustive,
  );

/** The refusal for `dimension`, with the upgrade URL under managed billing. */
export const limitReached = Effect.fn("limitReached")(function* (
  workspace: WorkspaceId,
  dimension: Dimension,
  used: number,
  allowed: number,
) {
  const settings = yield* AccountSettings;
  const plan = yield* planOfWorkspace(workspace);
  const upgradeUrl = Match.value(plan.billing).pipe(
    Match.when("managed", () => `${settings.origin}/settings/w/${workspace}/billing`),
    Match.when("off", () => null),
    Match.exhaustive,
  );
  return new LimitReached({
    allowed,
    dimension,
    message: `This workspace has ${used} of ${allowed} ${labels[dimension]} on the ${plan.plan} plan.`,
    plan: plan.plan,
    upgradeUrl,
    used,
  });
});

/** A workspace's usage row; a workspace without one is a defect. */
const usageOf = Effect.fn("usageOf")(function* (workspace: WorkspaceId) {
  const queries = yield* usageQueries;
  const found = yield* queries.usage(workspace).pipe(Effect.orDie);
  return yield* Option.match(found, {
    onNone: () => Effect.die(`Workspace ${workspace} has no usage row.`),
    onSome: Effect.succeed,
  });
});

/**
 * Reserves one of each of `reserve` and releases one of each of `release`, in one statement: all
 * of it happens or none of it. It fails with `LimitReached`, naming the first of `reserve` that is
 * at or over its allowance, when any is. Releasing never takes a count below zero, and is never
 * refused, so a workspace over a limit keeps everything it has.
 */
export const adjust = Effect.fn("adjust")(function* (
  workspace: WorkspaceId,
  dimensions: {
    readonly reserve: ReadonlyArray<Dimension>;
    readonly release: ReadonlyArray<Dimension>;
  },
): Effect.fn.Return<void, LimitReached, D1Client.D1Client | AccountSettings | PlanSettings> {
  const plan = yield* planOfWorkspace(workspace);
  const queries = yield* usageQueries;
  const change = changeOf(dimensions.reserve, dimensions.release);
  const changed = yield* queries
    .change({ change, limits: plan.limits, workspace })
    .pipe(Effect.orDie);
  if (Option.isNone(changed)) {
    const usage = yield* usageOf(workspace);
    // Only a dimension the change adds to can refuse it: one reserved and released stays as it is.
    const added = Array.filter(dimensions.reserve, (dimension) => change[dimension] > 0);
    const blocking = Array.findFirst(added, (dimension) =>
      Option.map(
        Option.filter(
          Option.fromNullOr(plan.limits[dimension]),
          (allowed) => usage[dimension] >= allowed,
        ),
        (allowed) => [dimension, allowed] as const,
      ),
    );
    // Between the update and the read, another request released what this one needed: try again.
    yield* Option.match(blocking, {
      onNone: () => adjust(workspace, dimensions),
      onSome: ([dimension, allowed]) =>
        Effect.flatMap(limitReached(workspace, dimension, usage[dimension], allowed), Effect.fail),
    });
  }
});

/** Reserves one of each of `dimensions` in `workspace`, or fails with `LimitReached`. */
export const reserve = (workspace: WorkspaceId, dimensions: ReadonlyArray<Dimension>) =>
  adjust(workspace, { release: [], reserve: dimensions });

/** Gives back one of each of `dimensions`; a count already at zero stays there. */
export const release = Effect.fn("release")(function* (
  workspace: WorkspaceId,
  dimensions: ReadonlyArray<Dimension>,
) {
  const queries = yield* usageQueries;
  yield* queries
    .change({ change: changeOf([], dimensions), limits: unlimited, workspace })
    .pipe(Effect.orDie);
});

/**
 * Runs `use`, the write a reservation pays for, under that reservation: it reserves first, and
 * releases again when `use` fails or dies. The whole runs uninterruptibly, so an interrupted request
 * never releases a reservation whose write D1 went on to commit; `use` should be that write alone.
 */
export const withReservation =
  (workspace: WorkspaceId, dimensions: ReadonlyArray<Dimension>) =>
  <A, E, R>(use: Effect.Effect<A, E, R>) =>
    Effect.uninterruptible(
      Effect.andThen(
        reserve(workspace, dimensions),
        Effect.onError(use, () => release(workspace, dimensions)),
      ),
    );

/** What `workspace`'s plan allows, what it uses and what is over. */
export const entitlementsOf = Effect.fn("entitlementsOf")(function* (workspace: WorkspaceId) {
  const plan = yield* planOfWorkspace(workspace);
  const usage = yield* usageOf(workspace);
  return {
    billing: plan.billing,
    graceEndsAt: plan.graceEndsAt,
    limits: plan.limits,
    overLimit: overLimitOf(plan.limits, usage),
    plan: plan.plan,
    status: plan.status,
    usage,
  } satisfies Entitlements;
});
