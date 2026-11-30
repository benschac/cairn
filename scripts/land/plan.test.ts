import assert from "node:assert/strict";
import { test } from "node:test";

import { Array, Effect, Option, Record, Result, Schema, Struct } from "effect";

import {
  blockers,
  chainBreak,
  checkSummary,
  links,
  mergeBlocker,
  orderStack,
  type PullRequest,
  REQUIRED_CHECK,
} from "./plan.ts";

import { publishStack, PushRefused } from "./publish.ts";

const pull = (
  number: number,
  headRefName: string,
  baseRefName: string,
  extra: Partial<PullRequest> = {},
): PullRequest => ({
  number,
  title: `pull ${number}`,
  headRefName,
  baseRefName,
  headRefOid: `oid-${number}`,
  isCrossRepository: false,
  isDraft: false,
  reviewDecision: "",
  labels: [{ name: "reviewed" }],
  mergeable: "MERGEABLE",
  statusCheckRollup: [
    {
      __typename: "CheckRun",
      workflowName: "CI",
      name: "check",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    },
  ],
  ...extra,
});

const numbers = (stack: readonly PullRequest[]) => Array.map(stack, (p) => p.number);

await test("orderStack follows base branches from the top down to the trunk, bottom first", () => {
  const pulls = [
    pull(3, "c", "b"),
    pull(9, "other", "main"),
    pull(1, "a", "main"),
    pull(2, "b", "a"),
  ];
  const ordered = orderStack(pulls, "c", "main");
  assert.ok(Result.isSuccess(ordered));
  assert.deepEqual(numbers(ordered.success), [1, 2, 3]);
});

const reason = (pulls: PullRequest[], top: string) => {
  const ordered = orderStack(pulls, top, "main");
  assert.ok(Result.isFailure(ordered));
  return ordered.failure;
};

await test("orderStack stops at a missing link instead of landing part of a stack", () => {
  assert.match(reason([pull(3, "c", "b")], "c"), /#3 targets b/);
  assert.match(reason([], "c"), /c has no open pull request/);
  assert.match(reason([pull(1, "a", "b"), pull(2, "b", "a")], "a"), /loop/);
  assert.match(reason([], "main"), /is the trunk/);
});

await test("orderStack ignores a fork whose branch has the same name", () => {
  assert.ok(
    Result.isFailure(orderStack([pull(7, "a", "main", { isCrossRepository: true })], "a", "main")),
  );
});

await test("a reviewed, mergeable pull request with passing checks has no blockers", () => {
  assert.deepEqual(blockers(pull(1, "a", "main")), []);
  assert.deepEqual(blockers(pull(1, "a", "main", { labels: [], reviewDecision: "APPROVED" })), []);
});

const blocks = (extra: Partial<PullRequest>, pattern: RegExp) =>
  assert.match(Array.join(blockers(pull(1, "a", "main", extra)), "; "), pattern);

await test("each unmet requirement blocks the pull request", () => {
  blocks({ isDraft: true }, /draft/);
  blocks({ labels: [] }, /not approved/);
  blocks({ labels: [{ name: "bug" }], reviewDecision: "CHANGES_REQUESTED" }, /not approved/);
  blocks({ mergeable: "UNKNOWN" }, /mergeable state is UNKNOWN/);
  blocks({ mergeable: "CONFLICTING" }, /CONFLICTING/);
  blocks({ statusCheckRollup: [] }, /CI has not run "check"/);
  blocks({ statusCheckRollup: null }, /CI has not run "check"/);
  // Another passing check does not stand in for CI's.
  blocks(
    { statusCheckRollup: [{ __typename: "StatusContext", context: "deploy", state: "SUCCESS" }] },
    /CI has not run "check"/,
  );
  blocks(
    {
      statusCheckRollup: [
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "check",
          status: "COMPLETED",
          conclusion: "FAILURE",
        },
      ],
    },
    /failed checks: check/,
  );
  blocks(
    {
      statusCheckRollup: [
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "check",
          status: "IN_PROGRESS",
          conclusion: "",
        },
      ],
    },
    /pending checks: check/,
  );
  blocks(
    { statusCheckRollup: [{ __typename: "StatusContext", context: "deploy", state: "ERROR" }] },
    /failed checks: deploy/,
  );
  blocks(
    { statusCheckRollup: [{ __typename: "StatusContext", context: "deploy", state: "PENDING" }] },
    /pending checks: deploy/,
  );
});

const skipping = (extra: Partial<PullRequest>) =>
  blockers(pull(1, "a", "main", extra), { skipCi: true });

const completed = (name: string, conclusion: string) => ({
  __typename: "CheckRun" as const,
  workflowName: "CI",
  name,
  status: "COMPLETED",
  conclusion,
});

await test("the required check must succeed even when optional jobs skip", () => {
  Array.forEach(["SKIPPED", "NEUTRAL"], (outcome) => {
    const extra = { statusCheckRollup: [completed(REQUIRED_CHECK, outcome)] };
    blocks(extra, /CI has not run "check"/);
    assert.deepEqual(skipping(extra), []);
    assert.deepEqual(
      blockers(
        pull(1, "a", "main", {
          statusCheckRollup: [completed(REQUIRED_CHECK, "SUCCESS"), completed("deploy", outcome)],
        }),
      ),
      [],
    );
  });
});

await test("--skip-ci lets pending and missing checks through, and still blocks a failed one", () => {
  assert.deepEqual(skipping({ statusCheckRollup: null }), []);
  assert.deepEqual(skipping({ statusCheckRollup: [] }), []);
  assert.deepEqual(
    skipping({
      statusCheckRollup: [
        {
          __typename: "CheckRun",
          workflowName: "CI",
          name: "check",
          status: "IN_PROGRESS",
          conclusion: "",
        },
      ],
    }),
    [],
  );
  assert.match(
    Array.join(
      skipping({
        statusCheckRollup: [
          {
            __typename: "CheckRun",
            workflowName: "CI",
            name: "check",
            status: "COMPLETED",
            conclusion: "FAILURE",
          },
        ],
      }),
      "; ",
    ),
    /failed checks: check/,
  );
  // Waiving CI waives nothing else.
  assert.match(Array.join(skipping({ labels: [], statusCheckRollup: null }), "; "), /not approved/);
  assert.match(Array.join(skipping({ isDraft: true }), "; "), /draft/);
});

await test("only the CI workflow check is evidence for the tip", () => {
  const run = {
    __typename: "CheckRun" as const,
    name: "check",
    status: "COMPLETED",
    conclusion: "SUCCESS",
  };
  const extra = {
    statusCheckRollup: [
      run,
      Struct.assign(run, { workflowName: null }),
      Struct.assign(run, { workflowName: "Other" }),
      { __typename: "StatusContext" as const, context: "check", state: "SUCCESS" },
    ],
  };
  blocks(extra, /CI has not run "check"/);
  assert.deepEqual(blockers(pull(2, "b", "a", extra), { topBranch: "c" }), []);
  const unsuccessful = {
    statusCheckRollup: [
      Struct.assign(run, { workflowName: "Other", conclusion: "FAILURE" }),
      { __typename: "StatusContext" as const, context: "check", state: "PENDING" },
    ],
  };
  assert.deepEqual(blockers(pull(2, "b", "a", unsuccessful), { topBranch: "c" }), [
    "failed checks: check",
    "pending checks: check",
  ]);
});

await test("only the requested stack tip needs the full check", () => {
  const top = "c";
  Array.forEach(
    [
      [],
      [completed(REQUIRED_CHECK, "SKIPPED")],
      [completed(REQUIRED_CHECK, "NEUTRAL")],
      [completed(REQUIRED_CHECK, "FAILURE")],
      [
        {
          __typename: "CheckRun" as const,
          workflowName: "CI",
          name: REQUIRED_CHECK,
          status: "IN_PROGRESS",
          conclusion: "",
        },
      ],
    ],
    (rollup) => {
      assert.deepEqual(
        blockers(pull(2, "b", "a", { statusCheckRollup: rollup }), { topBranch: top }),
        [],
      );
      assert.ok(
        Array.isReadonlyArrayNonEmpty(
          blockers(pull(3, top, "b", { statusCheckRollup: rollup }), { topBranch: top }),
        ),
      );
    },
  );
  assert.deepEqual(blockers(pull(3, top, "b"), { topBranch: top }), []);
});

await test("an intermediate PR still requires review, mergeability and its other checks", () => {
  const intermediate = pull(2, "b", "a", {
    isDraft: true,
    labels: [],
    mergeable: "CONFLICTING",
    statusCheckRollup: [
      completed(REQUIRED_CHECK, "FAILURE"),
      completed("license/cla", "FAILURE"),
      { __typename: "StatusContext", context: "other", state: "PENDING" },
    ],
  });
  const reasons = blockers(intermediate, { topBranch: "c" });
  assert.deepEqual(reasons, [
    "is a draft",
    'is not approved and has no "reviewed" label',
    "mergeable state is CONFLICTING",
    "failed checks: license/cla",
    "pending checks: other",
  ]);
  assert.deepEqual(
    blockers(intermediate, { topBranch: "c", skipCi: true }),
    Array.filter(reasons, (message) => message !== "pending checks: other"),
  );
});

await test("checkSummary counts skipped and neutral runs and successful statuses as passed", () => {
  const summary = checkSummary(
    pull(1, "a", "main", {
      statusCheckRollup: [
        { __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "SKIPPED" },
        { __typename: "CheckRun", name: "b", status: "COMPLETED", conclusion: "NEUTRAL" },
        { __typename: "StatusContext", context: "c", state: "SUCCESS" },
      ],
    }),
  );
  assert.deepEqual(summary, {
    hasFullCheck: false,
    passed: ["a", "b", "c"],
    pending: [],
    failed: [],
  });
});

await test("links pairs each head with the trunk or the head below it", () => {
  const stack = [pull(1, "a", "main"), pull(2, "b", "a")];
  assert.deepEqual(links(stack, "trunk"), [
    ["trunk", "oid-1"],
    ["oid-1", "oid-2"],
  ]);
});

// The number of the pull request chainBreak names, asking `isAncestor` what land.ts asks git.
const broken = (
  pulls: readonly PullRequest[],
  trunk: string,
  isAncestor: (a: string, b: string) => boolean,
) =>
  Option.map(
    chainBreak(
      pulls,
      trunk,
      Array.map(links(pulls, trunk), ([a, b]) => isAncestor(a, b)),
    ),
    (p) => p.number,
  );

await test("chainBreak names the first pull request that is not a straight line from the trunk", () => {
  const stack = [pull(1, "a", "main"), pull(2, "b", "a"), pull(3, "c", "b")];
  const rank = Record.fromEntries(
    Array.map(["trunk", "oid-1", "oid-2", "oid-3"], (oid, i) => [oid, i] as const),
  );
  const linear = (a: string, b: string) =>
    Option.match(Option.all([Record.get(rank, a), Record.get(rank, b)]), {
      onNone: () => false,
      onSome: ([ra, rb]) => ra < rb,
    });
  assert.deepEqual(broken(stack, "trunk", linear), Option.none());
  // The trunk moved: the bottom no longer sits on it.
  assert.deepEqual(broken(stack, "new-trunk", linear), Option.some(1));
  // The middle was rebased without the top.
  const staleTop = (a: string, b: string) =>
    a === "oid-2" && b === "oid-3" ? false : linear(a, b);
  assert.deepEqual(broken(stack, "trunk", staleTop), Option.some(3));
  // A pull request with no commits of its own has nothing to land, though git counts a commit as its own ancestor.
  const reflexive = (a: string, b: string) => a === b || linear(a, b);
  assert.deepEqual(
    broken([pull(1, "a", "main", { headRefOid: "trunk" })], "trunk", reflexive),
    Option.some(1),
  );
});

await test("mergeBlocker refuses a pull request whose commits include a merge, naming the first one", () => {
  assert.ok(Option.isNone(mergeBlocker([])));
  assert.match(
    Option.getOrThrow(mergeBlocker(["d3bb427 Merge commit 'd181060' into HEAD"])),
    /has 1 merge commit \(d3bb427 Merge commit 'd181060' into HEAD\); rebase/,
  );
  assert.match(
    Option.getOrThrow(mergeBlocker(["aaa Merge a", "bbb Merge b"])),
    /has 2 merge commits \(aaa Merge a, \.\.\.\)/,
  );
});

const exercise = async (pulls: readonly PullRequest[], failures: readonly string[]) => {
  const calls: string[] = [];
  const perform = (name: string) =>
    Effect.suspend(() => {
      calls.push(name);
      return Array.contains(failures, name) ? Effect.fail(name) : Effect.void;
    });
  const outcome = await Effect.runPromise(
    Effect.result(
      publishStack(pulls, {
        retarget: (pr) => perform(`move ${pr.number}`),
        restore: (pr) => perform(`restore ${pr.number}`),
        push: perform("push"),
        detail: (error) => error,
      }),
    ),
  );
  return { calls, outcome };
};
await test("publishing moves bases in order, restores only confirmed moves on failure, and pushes once", async () => {
  const stack = [pull(2, "b", "a"), pull(3, "c", "b")];
  assert.deepEqual((await exercise([], [])).calls, ["push"]);
  const success = await exercise(stack, []);
  assert.ok(Result.isSuccess(success.outcome));
  assert.deepEqual(success.calls, ["move 2", "move 3", "push"]);
  const partial = await exercise(stack, ["move 3"]);
  assert.deepEqual(partial.calls, ["move 2", "move 3", "restore 2"]);
  assert.ok(Result.isFailure(partial.outcome) && Schema.is(PushRefused)(partial.outcome.failure));
  assert.equal(partial.outcome.failure.restored, 1);
  assert.equal(partial.outcome.failure.detail, "move 3");
  const refused = await exercise(stack, ["push"]);
  assert.deepEqual(refused.calls, ["move 2", "move 3", "push", "restore 2", "restore 3"]);
  assert.ok(Result.isFailure(refused.outcome) && Schema.is(PushRefused)(refused.outcome.failure));
  assert.equal(refused.outcome.failure.restored, 2);
});

await test("rollback attempts every confirmed move and reports each base that still needs restoring", async () => {
  const stack = [pull(2, "b", "a"), pull(3, "c", "b"), pull(4, "d", "c")];
  const { calls, outcome } = await exercise(stack, ["push", "restore 2", "restore 4"]);
  assert.deepEqual(calls, [
    "move 2",
    "move 3",
    "move 4",
    "push",
    "restore 2",
    "restore 3",
    "restore 4",
  ]);
  assert.ok(Result.isFailure(outcome));
  assert.equal(outcome.failure.restored, 1);
  assert.equal(outcome.failure.detail, "push");
  assert.deepEqual(outcome.failure.unresolved, [
    { number: 2, base: "a", detail: "restore 2" },
    { number: 4, base: "c", detail: "restore 4" },
  ]);
  assert.match(outcome.failure.message, /push/);
  assert.match(outcome.failure.message, /#2 to a: restore 2/);
  assert.match(outcome.failure.message, /#4 to c: restore 4/);
});
