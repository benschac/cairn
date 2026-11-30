import { createHash, randomUUID } from "node:crypto";
import { ContinueInput, DecisionId, PlanInput, Sha256Hex, operations } from "@prddd/contract";
import {
  Array,
  Console,
  Context,
  Option,
  Struct,
  DateTime,
  Effect,
  FileSystem,
  Path,
  Predicate,
  Record,
  Ref,
  Schema,
  String,
} from "effect";
import {
  AcceptRefused,
  ManifestRefused,
  PartRefused,
  PlannerRefused,
  RespecRefused,
  plan,
  resumeCheckpoint,
  simulatePlan,
  EDIT_SPEC,
  SPEC_CHANGED,
  planDraftWarnings,
  withLivePlanning,
  type PlanOptions,
} from "../commands/plan.ts";
import { SqlSchema } from "effect/sql";
import { MissingFile, MalformedFile, UnreadableFile } from "../workspace.ts";
import { PlannerError } from "../planner.ts";
import { isAbandoned } from "./owner.ts";
import { checkedEntry } from "./paths.ts";
import { OperationContext } from "./run.ts";
import { WriteLog } from "../write-log.ts";
import {
  DecisionPayload,
  decisionFiles,
  PlanFile,
  AskedSpecReview,
  TerminalTaskReview,
  WrittenFiles,
  type PendingPlan,
} from "./plan-state.ts";

const hash = (value: string | Uint8Array) =>
  Sha256Hex.make(createHash("sha256").update(value).digest("hex"));
const optionsFor = (input: PlanInput): PlanOptions => ({
  part: input.part,
  respec: input.respec,
  spec: input.stopAfter === "spec",
  yes: false,
  dryRun: input.dryRun,
  planner: {
    source: input.source ?? undefined,
    provider: input.provider ?? undefined,
    model: input.model ?? undefined,
  },
});

class PlanFailure extends Schema.TaggedError<PlanFailure>()("PlanFailure", {
  code: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {
  operationError() {
    return { code: this.code, hint: this.hint, field: null };
  }
}
const fail = (code: string, message: string, hint: string, files: ReadonlyArray<string> = []) =>
  new PlanFailure({
    code,
    message: Array.isReadonlyArrayNonEmpty(files)
      ? message + " " + Array.join(files, ", ")
      : message,
    hint,
  });
const MANIFEST_NOT_WRITTEN = "The manifest was not written.";
const staleHint = "Call plan again; it continues from the files as they are.";
const asFailure = (error: unknown) =>
  Schema.is(
    Schema.Union([
      PlanFailure,
      MissingFile,
      MalformedFile,
      UnreadableFile,
      ManifestRefused,
      RespecRefused,
      PartRefused,
      AcceptRefused,
      PlannerRefused,
    ]),
  )(error)
    ? error
    : fail(
        "plan-failed",
        Schema.is(PlannerError)(error)
          ? error.reason
          : Predicate.isError(error) && error.message !== ""
            ? error.message
            : "The planning step failed.",
        "Check the planning inputs and retry.",
      );
const encodedPayload = Schema.fromJsonString(DecisionPayload);
const fileHashes = Schema.Record(PlanFile, Sha256Hex);
const envelope = Schema.fromJsonString(
  Schema.Struct({ payload: Schema.String, files: fileHashes }),
);
const snapshot = Effect.fn("planDecision.snapshot")(function* (payload: string) {
  const { root } = yield* WriteLog;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = createHash("sha256");
  const entries = yield* Effect.forEach(decisionFiles, (file) =>
    Effect.gen(function* () {
      const exists = yield* checkedEntry(root, path.join(".cairn", file), "File", true);
      const bytes = exists ? yield* fs.readFile(path.join(root, ".cairn", file)) : new Uint8Array();
      digest.update(bytes);
      return [file, hash(bytes)] as const;
    }),
  );
  digest.update(hash(payload));
  return {
    revision: Sha256Hex.make(digest.digest("hex")),
    files: yield* Schema.decodeUnknownEffect(fileHashes)(Record.fromEntries(entries)),
  };
});
const issue = Effect.fn("planDecision.issue")(function* (
  input: PlanInput,
  state: PendingPlan,
  expected: Readonly<Record<string, string>>,
  parent?: string,
) {
  const payload = yield* Schema.encodeEffect(encodedPayload)({ input, state });
  const { revision, files } = yield* snapshot(payload);
  const changed = Array.filter(decisionFiles, (file) => expected[file] !== files[file]);
  if (Array.isReadonlyArrayNonEmpty(changed))
    return yield* fail(
      "stale-decision",
      state.review.checkpoint === "tasks" && Array.contains(changed, "spec.md")
        ? SPEC_CHANGED
        : "The plan changed while the planner was working.",
      staleHint,
      Array.map(changed, (file) => `.cairn/${file}`),
    );
  const text = yield* Schema.encodeEffect(envelope)({ payload, files });
  const id = DecisionId.make(`d_${String.replaceAll("-", "")(randomUUID())}`);
  const { checkpoint } = state.review;
  const now = yield* DateTime.now;
  const context = yield* OperationContext;
  const sql = yield* context.database;
  // The decision continued is used once its successor exists, and not before: a process that stops
  // between the two must not leave both open.
  yield* Effect.gen(function* () {
    yield* sql`insert into plan_decisions(id,checkpoint,revision,payload,created_at) values(${id},${checkpoint},${revision},${text},${DateTime.formatIso(now)})`;
    if (parent !== undefined)
      yield* sql`update plan_decisions set used_at=${DateTime.formatIso(now)} where id=${parent} and claim=${context.id}`;
  }).pipe(sql.withTransaction);
  const flag = checkpoint === "statements" ? "--answers <file.json>" : "--answer yes";
  return {
    kind: "needs-decision" as const,
    decision: id,
    checkpoint,
    revision,
    review: state.review,
    continueWith: `Ask the person, then call plan_continue with decision ${id} (CLI: prd plan --continue ${id} ${flag}).`,
  };
});
const written = Effect.gen(function* () {
  const log = yield* WriteLog;
  return yield* Ref.get(log.changed);
});
/** A terminal adapter can opt into rendering planner messages on its own console. */
export class PlanTerminalOutput extends Context.Service<
  PlanTerminalOutput,
  typeof Console.Console.Service
>()("plan/TerminalOutput") {}
const routeOutput = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const console = yield* Console.Console;
    const terminal = yield* Effect.serviceOption(PlanTerminalOutput);
    return yield* Effect.provideService(
      effect,
      Console.Console,
      Option.getOrElse(terminal, () =>
        Struct.assign(console, {
          log: (...args: ReadonlyArray<unknown>) => console.error(...args),
        }),
      ),
    );
  });
const runStep = Effect.fn("planDecision.step")(function* (
  input: PlanInput,
  resume?: {
    state: PendingPlan;
    answer: ContinueInput;
    files: Readonly<Record<string, string>>;
    edited: boolean;
  },
) {
  const options = optionsFor(input);
  const context = yield* OperationContext;
  yield* context.progress(
    resume === undefined
      ? "Starting plan"
      : `Continuing after ${resume.state.review.checkpoint} review`,
  );
  if (input.dryRun) {
    const report = yield* routeOutput(simulatePlan(options));
    if (report === undefined)
      return yield* fail("plan-failed", "No dry-run report.", "Check the planning input.");
    return report;
  }
  const action =
    resume === undefined
      ? plan(options)
      : resumeCheckpoint(options, resume.state, resume.answer, resume.edited);
  // The files as the step found them, which a decision it returns must still match but for its own
  // writes: an edit made while the model worked is not what the model read.
  const baseline = resume === undefined ? (yield* snapshot("")).files : resume.files;
  const wroteFiles = yield* Ref.make<Readonly<Record<string, string>>>({});
  return yield* routeOutput(action).pipe(
    Effect.provideService(WrittenFiles, wroteFiles),
    Effect.andThen(
      Effect.gen(function* () {
        const wrote = yield* written;
        const review = yield* Effect.serviceOption(TerminalTaskReview);
        const answered = Option.isSome(review) ? yield* Ref.get(review.value) : null;
        if (answered === "no")
          return { kind: "stopped" as const, wrote, message: MANIFEST_NOT_WRITTEN };
        return input.stopAfter === "spec"
          ? { kind: "stopped" as const, wrote, message: EDIT_SPEC }
          : { kind: "done" as const, wrote, warnings: yield* planDraftWarnings(options) };
      }),
    ),
    Effect.catchTag("PlanningCheckpoint", (request) =>
      Effect.flatMap(Ref.get(wroteFiles), (wrote) =>
        issue(input, request.state, Struct.assign(baseline, wrote), resume?.answer.decision),
      ),
    ),
  );
});
/** A decision whose files changed since it was issued. A claimed statements review may have saved its answers. */
const stale = (claimed: boolean, checkpoint: string, changed: ReadonlyArray<string>) =>
  fail(
    "stale-decision",
    claimed && checkpoint === "statements"
      ? "The interrupted review may have saved answers in prd.md. Restart planning to keep those answers."
      : "The plan changed after this review.",
    staleHint,
    Array.map(changed, (file) => `.cairn/${file}`),
  );
/**
 * The decision files that changed since `stored` was issued. While the interactive loop's spec
 * question waits, a person may edit `spec.md`: the tasks are drafted from the edited file
 * (step 6 of `spec.planning.cairn-plan`), so for the decision that loop asked about
 * (`AskedSpecReview`) that edit alone is not a change. Any other continuation, JSON, MCP or an
 * explicit `--continue`, approves the files the decision was issued with, and such an edit makes
 * it stale.
 */
const changesSince = Effect.fn("planDecision.changes")(function* (
  decision: string,
  checkpoint: string,
  stored: typeof envelope.Type,
) {
  const current = yield* snapshot(stored.payload);
  const changed = Array.filter(decisionFiles, (file) => stored.files[file] !== current.files[file]);
  const asked = yield* Effect.serviceOption(AskedSpecReview);
  const edited =
    Option.exists(asked, (id) => id === decision) &&
    checkpoint === "spec" &&
    Array.isReadonlyArrayNonEmpty(changed) &&
    Array.every(changed, (file) => file === "spec.md");
  return { current, changed: edited ? [] : changed, edited };
});
/** The owner of an operation that claimed a decision, with when it last renewed its lease. */
const ClaimOwner = {
  ownerBirth: Schema.NullOr(Schema.String),
  ownerOrigin: Schema.NullOr(Schema.String),
  ownerRenewed: Schema.NullOr(Schema.Int),
};
/** A decision with the operation that claimed it, if any. */
const ClaimedDecision = Schema.Struct({
  checkpoint: Schema.String,
  usedAt: Schema.NullOr(Schema.String),
  payload: Schema.String,
  revision: Schema.String,
  claim: Schema.NullOr(Schema.String),
  answerHash: Schema.NullOr(Schema.String),
  ownerPid: Schema.NullOr(Schema.Int),
  ...ClaimOwner,
  outcome: Schema.NullOr(Schema.String),
});
/** An open operation that claimed another task decision. */
const OtherClaim = Schema.Struct({ id: Schema.String, ownerPid: Schema.Int, ...ClaimOwner });
/** A claim as a continuation read it: its operation, if any, and when that one last renewed its lease. */
const ObservedClaim = Schema.Struct({
  decision: Schema.String,
  claim: Schema.NullOr(Schema.String),
  renewed: Schema.NullOr(Schema.Int),
});
const Changed = Schema.Struct({ id: Schema.String });
/**
 * A claim, or its owner's lease, changed between the read that judged its owner gone and the write
 * that would take over: the owner may have renewed in between, so the decision is read again.
 */
class ClaimChanged extends Schema.TaggedError<ClaimChanged, { readonly brand: unique symbol }>()(
  "ClaimChanged",
  {},
) {}
const decide = Effect.fn("planDecision.continue")(function* (answer: ContinueInput) {
  const context = yield* OperationContext;
  const sql = yield* context.database;
  const decisionRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: ClaimedDecision,
    execute: (decision) =>
      sql`select d.checkpoint,d.used_at,d.payload,d.revision,d.claim,d.answer_hash,o.owner_pid,o.owner_birth,o.owner_origin,o.renewed_at as owner_renewed,o.outcome
        from plan_decisions d left join operations o on o.id=d.claim where d.id=${decision}`,
  });
  const found = yield* decisionRow(answer.decision);
  if (Option.isNone(found))
    return yield* fail(
      "unknown-decision",
      "Unknown planning decision.",
      "Call plan to obtain its current decision.",
    );
  const row = found.value;
  const used = () =>
    fail(
      "decision-used",
      "This planning decision has already been used.",
      "Use the next decision, or call plan again.",
    );
  if (row.usedAt !== null) return yield* used();
  if (
    row.claim !== null &&
    row.outcome === null &&
    (row.ownerPid === null ||
      !(yield* isAbandoned(row.ownerPid, row.ownerBirth, row.ownerOrigin, row.ownerRenewed)))
  )
    return yield* used();
  const responseText = yield* Schema.encodeEffect(Schema.fromJsonString(ContinueInput))(answer);
  const responseHash = hash(responseText);
  const stored = yield* Schema.decodeEffect(envelope)(row.payload);
  const { input, state } = yield* Schema.decodeEffect(encodedPayload)(stored.payload);
  if (state.review.checkpoint === "statements") {
    const allowed = Array.map(state.review.drafts, (draft) => draft.id);
    if (
      answer.answer !== null ||
      Array.some(Record.keys(answer.answers), (key) => !Array.contains(allowed, key))
    )
      return yield* fail(
        "invalid-input",
        "These answers do not match the pending statements.",
        "Answer only the statements in this review.",
      );
  } else if (answer.answer === null || !Record.isEmptyRecord(answer.answers))
    return yield* fail(
      "invalid-input",
      "This checkpoint needs a yes or no answer.",
      "Supply answer and an empty answers object.",
    );
  const approving = state.review.checkpoint === "tasks" && answer.answer === "yes";
  if (approving) {
    const otherClaims = SqlSchema.findAll({
      Request: Schema.String,
      Result: OtherClaim,
      execute: (decision) =>
        sql`select o.id,o.owner_pid,o.owner_birth,o.owner_origin,o.renewed_at as owner_renewed from plan_decisions d join operations o on o.id=d.claim where d.id!=${decision} and d.checkpoint='tasks' and d.used_at is null and o.outcome is null`,
    });
    // Interrupts a stopped claim only while its lease is the one judged lapsed.
    const interruptStopped = SqlSchema.findAll({
      Request: Schema.Struct({ id: Schema.String, renewed: Schema.NullOr(Schema.Int) }),
      Result: Changed,
      execute: ({ id, renewed }) =>
        sql`update operations set outcome='interrupted',ended_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where id=${id} and outcome is null and renewed_at is ${renewed} returning id`,
    });
    const others = yield* otherClaims(answer.decision);
    yield* Effect.forEach(others, (o) =>
      Effect.gen(function* () {
        if (yield* isAbandoned(o.ownerPid, o.ownerBirth, o.ownerOrigin, o.ownerRenewed))
          yield* interruptStopped({ id: o.id, renewed: o.ownerRenewed }).pipe(
            Effect.filterOrFail(Array.isReadonlyArrayNonEmpty, () => new ClaimChanged()),
          );
      }),
    );
  }
  const now = yield* DateTime.now;
  // The claim is taken only while it, and its owner's lease, are as read above: an owner that
  // renewed since it was judged gone keeps its claim.
  const takeClaim = SqlSchema.findAll({
    Request: Schema.Struct({
      ...ObservedClaim.fields,
      answerHash: Schema.String,
      approving: Schema.Boolean,
    }),
    Result: Changed,
    execute: (observed) =>
      sql`update plan_decisions set claim=${context.id},answer_hash=${observed.answerHash} where id=${observed.decision} and claim is ${observed.claim} and used_at is null
      and (select renewed_at from operations where id=${observed.claim}) is ${observed.renewed}
      and (${observed.approving ? 0 : 1} or not exists(
        select 1 from plan_decisions d join operations o on o.id=d.claim where d.id!=${observed.decision}
        and d.checkpoint='tasks' and d.used_at is null and o.outcome is null
      )) returning id`,
  });
  const stillObserved = SqlSchema.findAll({
    Request: ObservedClaim,
    Result: Changed,
    execute: (observed) =>
      sql`select id from plan_decisions where id=${observed.decision} and claim is ${observed.claim} and used_at is null
      and (select renewed_at from operations where id=${observed.claim}) is ${observed.renewed}`,
  });
  const observed = { decision: answer.decision, claim: row.claim, renewed: row.ownerRenewed };
  const claimed = yield* takeClaim({ ...observed, answerHash: responseHash, approving });
  if (Array.isReadonlyArrayEmpty(claimed)) {
    const unchanged = yield* stillObserved(observed);
    if (Array.isReadonlyArrayNonEmpty(unchanged))
      return yield* fail(
        "decision-busy",
        "Another task review is being applied.",
        "Wait for the other review, then continue this decision again.",
      );
    return yield* new ClaimChanged();
  }
  const { current, changed, edited } = yield* changesSince(
    answer.decision,
    state.review.checkpoint,
    stored,
  );
  // A stopped process may already have published some approved task files. Continue only the same
  // answer and only when each changed file has exactly the bytes in its immutable write set, and
  // the stopped claim published it: another approval with the same writes is not this one's.
  // A claim killed between a rename and its journal commit left the rename outstanding; settle it
  // first, so a file it did publish counts as its own.
  if (row.claim !== null) yield* context.reconcile(row.claim);
  const published =
    row.claim === null
      ? []
      : yield* sql<{
          value: string;
        }>`select j.value from operations o, json_each(o.changed) j where o.id=${row.claim}`;
  const recovering =
    row.claim !== null &&
    row.answerHash === responseHash &&
    state.review.checkpoint === "tasks" &&
    answer.answer === "yes" &&
    Array.isReadonlyArrayNonEmpty(changed) &&
    Array.every(
      changed,
      (file) =>
        Array.some(published, ({ value }) => value === `.cairn/${file}`) &&
        Array.some(
          state.writes,
          (write) => write.file === file && hash(write.text) === current.files[file],
        ),
    );
  if (
    ((current.revision !== row.revision && !edited) || Array.isReadonlyArrayNonEmpty(changed)) &&
    !recovering
  )
    return yield* stale(row.claim !== null, state.review.checkpoint, changed);
  if (recovering) {
    // This claim takes over what the stopped one published, so a retry after this one stops can
    // still recover those files before this claim publishes them again.
    const carried = Array.map(published, ({ value }) => value);
    const log = yield* WriteLog;
    yield* Ref.update(log.changed, (files) => Array.dedupe(Array.appendAll(files, carried)));
    yield* Effect.forEach(
      carried,
      (file) =>
        sql`update operations set changed=json_insert(changed,'$[#]',${file}) where id=${context.id}
          and not exists (select 1 from json_each(changed) where value=${file})`,
      { discard: true },
    );
  }
  const result =
    answer.answer === "no"
      ? {
          kind: "stopped" as const,
          wrote: [],
          message: state.review.checkpoint === "spec" ? EDIT_SPEC : MANIFEST_NOT_WRITTEN,
        }
      : yield* runStep(input, { state, answer, files: current.files, edited });
  // A successor decision marked this one used when it was stored.
  if (result.kind !== "needs-decision")
    yield* sql`update plan_decisions set used_at=${DateTime.formatIso(now)} where id=${answer.decision} and claim=${context.id}`;
  return result;
});
export const planOperation = {
  ...operations.plan,
  run: (input: PlanInput) =>
    snapshot("")
      .pipe(Effect.andThen(runStep(input)))
      .pipe(Effect.mapError(asFailure)),
};
export const planContinueOperation = {
  ...operations["plan-continue"],
  run: (input: ContinueInput) =>
    decide(input).pipe(
      Effect.retry({ while: (error) => Predicate.isTagged(error, "ClaimChanged") }),
      Effect.mapError(asFailure),
    ),
};
export const planAcceptOperation = {
  ...operations["plan-accept"],
  run: ({ section }: (typeof operations)["plan-accept"]["input"]["Type"]) =>
    routeOutput(plan({ accept: section, respec: false, spec: false, yes: false })).pipe(
      Effect.andThen(written),
      Effect.map((wrote) => ({ wrote })),
      Effect.mapError(asFailure),
    ),
};

/** Transport adapters share the live planner configuration; fixture callers can supply their own Planner. */
export const livePlanOperation = {
  ...operations.plan,
  run: (input: PlanInput) =>
    withLivePlanning(optionsFor(input), planOperation.run(input)).pipe(Effect.mapError(asFailure)),
};
export const livePlanContinueOperation = {
  ...operations["plan-continue"],
  run: (answer: ContinueInput) =>
    Effect.gen(function* () {
      const sql = yield* (yield* OperationContext).database;
      const [row] = yield* sql<{
        payload: string;
        checkpoint: string;
        usedAt: string | null;
        claim: string | null;
      }>`select payload,checkpoint,used_at,claim from plan_decisions where id=${answer.decision}`;
      if (row === undefined)
        return yield* fail(
          "unknown-decision",
          "Unknown planning decision.",
          "Call plan to obtain its current decision.",
        );
      const stored = yield* Schema.decodeEffect(envelope)(row.payload);
      if (row.usedAt !== null)
        return yield* fail(
          "decision-used",
          "This planning decision has already been used.",
          "Use the next decision, or call plan again.",
        );
      if (row.checkpoint !== "tasks") {
        const { changed } = yield* changesSince(answer.decision, row.checkpoint, stored);
        if (Array.isReadonlyArrayNonEmpty(changed))
          return yield* stale(row.claim !== null, row.checkpoint, changed);
      }
      const { input } = yield* Schema.decodeEffect(encodedPayload)(stored.payload);
      return yield* withLivePlanning(
        optionsFor(input),
        planContinueOperation.run(answer),
        answer.answer === "no" || row.checkpoint === "tasks" ? false : undefined,
      );
    }).pipe(Effect.mapError(asFailure)),
};
export const livePlanAcceptOperation = {
  ...operations["plan-accept"],
  run: (input: (typeof operations)["plan-accept"]["input"]["Type"]) =>
    withLivePlanning(
      { respec: false, spec: false, yes: false, accept: input.section },
      planAcceptOperation.run(input),
      false,
    ).pipe(Effect.mapError(asFailure)),
};
