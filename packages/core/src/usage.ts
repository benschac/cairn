import { TaskId } from "@prddd/contract";
import { Array, HashMap, Number, Option, Record, Result, Schema } from "effect";

/** What a session was for: a task's own attempt, a review of it, or the resolution of a conflict. */
export const Purpose = Schema.Literals(["attempt", "review", "conflict"]);
export type Purpose = typeof Purpose.Type;

/** A stored session as usage sees it. `parentId` links a subagent to the session that started it. */
export interface UsageSession {
  readonly id: string;
  readonly taskId: string | null;
  readonly parentId: string | null;
  readonly purpose: Purpose | null;
}

/** One provider call of a session, as `usage_calls` keeps it. Counts a log did not report are null. */
export interface UsageCall {
  readonly sessionId: string;
  readonly callKey: string;
  readonly at: string;
  readonly model: string | null;
  readonly reasoning: string | null;
  readonly input: number | null;
  readonly cachedInput: number | null;
  readonly output: number | null;
  readonly reasoningTokens: number | null;
}

/** The part of a shared session that belongs to one task. */
export interface Allocation {
  readonly sessionId: string;
  readonly taskId: string;
  readonly share: number;
}

/** One session whose usage counts toward a task, with its subagents' calls folded in, and the share it counts for. */
export interface SessionUsage {
  readonly sessionId: string;
  readonly share: number;
  readonly calls: ReadonlyArray<UsageCall>;
}

/** The sessions behind a task's usage, and their share-weighted token totals. */
export interface TaskUsage {
  readonly sessions: ReadonlyArray<SessionUsage>;
  readonly total: {
    readonly calls: number;
    readonly input: number;
    readonly cachedInput: number;
    readonly output: number;
    readonly reasoningTokens: number;
  };
}

// Float sums of shares such as 0.1 + 0.2 + 0.7 can land a hair over 1.
const TOLERANCE = 1e-9;

/** A share of a session: more than none of it and at most all of it. */
export const Share = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1));

/**
 * How a shared session is split: one share per task, none repeated, adding up to at most 1.
 * Whatever is not allocated stays unassigned.
 */
export const Shares = Schema.Array(Schema.Struct({ share: Share, taskId: TaskId })).check(
  Schema.makeFilter((shares) => {
    if (
      Array.length(Array.dedupeWith(shares, (a, b) => a.taskId === b.taskId)) !==
      Array.length(shares)
    )
      return "A task can have only one share of a session.";
    return Number.sumAll(Array.map(shares, ({ share }) => share)) > 1 + TOLERANCE
      ? "The shares of a session add up to more than 1."
      : undefined;
  }),
);

const count = (tokens: number | null) => Option.getOrElse(Option.fromNullOr(tokens), () => 0);

/** The session at the top of a subagent chain. A missing parent or a cycle ends the walk at the last session found. */
const rootOf = <S extends UsageSession>(
  byId: HashMap.HashMap<string, S>,
  session: S,
  seen: ReadonlyArray<string> = [session.id],
): S =>
  Option.match(
    Option.flatMap(Option.fromNullOr(session.parentId), (parentId) =>
      Array.contains(seen, parentId) ? Option.none() : HashMap.get(byId, parentId),
    ),
    {
      onNone: () => session,
      onSome: (parent) => rootOf(byId, parent, Array.append(seen, parent.id)),
    },
  );

/** A session that starts a chain of subagents, and the ids of every session in the chain, itself among them. */
export interface SessionTree<S extends UsageSession> {
  readonly root: S;
  readonly members: ReadonlyArray<string>;
}

/** The chains of `sessions`, one for each session that no other session started. */
export const treesOf = <S extends UsageSession>(
  sessions: ReadonlyArray<S>,
): ReadonlyArray<SessionTree<S>> => {
  const byId = HashMap.fromIterable(
    Array.map(sessions, (session) => [session.id, session] as const),
  );
  const owners = Array.map(sessions, (session) => [session.id, rootOf(byId, session)] as const);
  return Array.map(
    Record.values(Array.groupBy(owners, ([, root]) => root.id)),
    (group): SessionTree<S> => ({
      members: Array.map(group, ([id]) => id),
      root: Array.headNonEmpty(group)[1],
    }),
  );
};

/**
 * What a task's sessions used. Each distinct session counts once, however many commits name it: the
 * task's own sessions with their review and conflict sessions, and their subagents, which count
 * toward the session that started them. A session with allocations counts for the task's share of
 * them; one without goes wholly to its task; one with neither goes to nothing. A call repeated
 * under one session counts once.
 */
export const taskUsageOf = (
  task: string,
  sessions: ReadonlyArray<UsageSession>,
  calls: ReadonlyArray<UsageCall>,
  allocations: ReadonlyArray<Allocation>,
): TaskUsage => {
  const byId = HashMap.fromIterable(
    Array.map(sessions, (session) => [session.id, session] as const),
  );
  const owners = Array.map(sessions, (session) => [session.id, rootOf(byId, session)] as const);
  const shareOf = (root: UsageSession) => {
    const own = Array.filter(allocations, (allocation) => allocation.sessionId === root.id);
    return Array.isReadonlyArrayNonEmpty(own)
      ? Number.sumAll(
          Array.map(
            Array.filter(own, (allocation) => allocation.taskId === task),
            (allocation) => allocation.share,
          ),
        )
      : root.taskId === task
        ? 1
        : 0;
  };
  const once = Record.values(
    Record.map(
      Array.groupBy(calls, (call) => `${call.sessionId}\n${call.callKey}`),
      Array.headNonEmpty,
    ),
  );
  const roots: ReadonlyArray<UsageSession> = Array.dedupeWith(
    Array.map(owners, ([, root]) => root),
    (a, b) => a.id === b.id,
  );
  const counted = Array.filterMap(roots, (root) => {
    const share = shareOf(root);
    if (share <= 0) return Result.failVoid;
    const members = Array.filterMap(owners, ([id, owner]) =>
      owner.id === root.id ? Result.succeed(id) : Result.failVoid,
    );
    return Result.succeed({
      calls: Array.filter(once, (call) => Array.contains(members, call.sessionId)),
      sessionId: root.id,
      share,
    });
  });
  const weighted = (tokens: (call: UsageCall) => number | null) =>
    Number.sumAll(
      Array.flatMap(counted, ({ calls: own, share }) =>
        Array.map(own, (call) => share * count(tokens(call))),
      ),
    );
  return {
    sessions: counted,
    total: {
      cachedInput: weighted((call) => call.cachedInput),
      calls: Number.sumAll(
        Array.map(counted, ({ calls: own, share }) => share * Array.length(own)),
      ),
      input: weighted((call) => call.input),
      output: weighted((call) => call.output),
      reasoningTokens: weighted((call) => call.reasoningTokens),
    },
  };
};
