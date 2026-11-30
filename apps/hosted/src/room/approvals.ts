import { GateApproval, Conflict, Forbidden, RevisionId, type Author } from "@prddd/contract/hosted";
import { TaskId } from "@prddd/contract";
import { Array, DateTime, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { makePlans } from "./plan.ts";
import { RoomWrites } from "./writes.ts";
const encoded = Schema.fromJsonString(GateApproval);
const waiting = () =>
  new Conflict({
    field: "task",
    message: "This task is not waiting for human approval in the latest plan.",
  });
export const makeApprovals = Effect.gen(function* () {
  const writes = yield* RoomWrites;
  const plans = yield* makePlans;
  const sql = yield* SqlClient.SqlClient;
  const list = sql<{
    approval: string;
  }>`select approval from gate_approvals where seq in (select max(seq) from gate_approvals group by json_extract(approval,'$.task')) order by seq`.pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, (row) => Schema.decodeEffect(encoded)(row.approval)),
    ),
    Effect.orDie,
  );
  const approve = Effect.fn("room.approve")(function* (input: {
    task: TaskId;
    author: Author;
    epoch: number;
    clientId: string;
  }) {
    if (input.author.principal.kind !== "user")
      return yield* new Forbidden({ message: "Only a person can approve a gate." });
    const key = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)))([
      "gate",
      input.author.principal.userId,
      input.task,
      input.clientId,
    ]).pipe(Effect.orDie);
    return yield* writes
      .acceptOnce({ clientId: key, epoch: input.epoch, result: GateApproval }, (next) =>
        Effect.gen(function* () {
          const latest = yield* plans.read.pipe(Effect.mapError(waiting));
          const task = Array.findFirst(
            latest.snapshot.tasks,
            (t) => t.id === input.task && t.status === "blocked_on_human",
          );
          if (Option.isNone(task)) return yield* waiting();
          const revisions = yield* sql<{
            kind: string;
            revision: RevisionId;
          }>`select kind,revision from current`.pipe(Effect.orDie);
          const revision = (kind: string) =>
            Array.findFirst(revisions, (r) => r.kind === kind).pipe(
              Option.map((r) => r.revision),
              Option.getOrNull,
            );
          const prdRevision = revision("prd");
          if (prdRevision === null) return yield* waiting();
          const at = yield* DateTime.now;
          const approval: GateApproval = {
            task: input.task,
            by: input.author,
            at,
            inputs: {
              plan: latest.record.id,
              prdRevision,
              specRevision: revision("spec"),
              // A snapshot lists a task's commits oldest first, so the newest is the last.
              head: Option.getOrNull(Array.last(task.value.commits).pipe(Option.map((c) => c.sha))),
            },
          };
          const body = yield* Schema.encodeEffect(encoded)(approval).pipe(Effect.orDie);
          const seq = yield* next;
          yield* sql`insert into gate_approvals(seq,approval) values(${seq},${body})`.pipe(
            Effect.orDie,
          );
          return { result: approval, messages: [{ type: "approval" as const, seq, approval }] };
        }),
      )
      .pipe(Effect.catchTags({ SchemaError: Effect.die, SqlError: Effect.die }));
  });
  return { approve, list };
});
