import { statsOperation } from "../operations/stats.ts";
import { runOperation } from "../operations/run.ts";
import { reportOperationError } from "../operations/cli.ts";
import {
  Judgment as JudgmentSchema,
  JudgmentTarget,
  Label,
  LabelAnswer,
  LabelledNote,
  LabelQuestion,
  SideAnswer,
  StatsReport,
  TaskId,
  Verdict,
  type Judgment,
  type ManifestTask,
} from "@prddd/contract";
import { metricsOf, type MetricTask } from "@prddd/core/metrics";
import { activityCostOf, attemptsFor, taskCostOf } from "@prddd/core/attempts";
import { judgeStatsOf, JudgeStats, MIN_LABELS, type StatsExample } from "@prddd/core/judge-stats";
import { SIDE_QUESTIONS } from "@prddd/core/judging/side-questions";
import { effectiveLabelsOf } from "@prddd/core/labels";
import { outcomeLabelsOf, type JudgedExample } from "@prddd/core/outcome-labels";
import type { Config } from "@prddd/contract";
import {
  Array,
  Console,
  Order,
  String,
  DateTime,
  Effect,
  FileSystem,
  Path,
  Option,
  Record,
  Result,
  Schema,
} from "effect";
import { SqliteClient } from "@effect/sql-sqlite-node";
import { SqlClient, SqlSchema } from "effect/sql";
import { MainCheckout } from "../main-checkout.ts";
import { Command, Flag } from "effect/cli";
import { sha256Of } from "../judge.ts";
import { checkDatabasePaths, checkedEntry } from "../operations/paths.ts";
import {
  CAIRN_DIRECTORY,
  loadManifest,
  loadEvents,
  loadConfig,
  loadJudgments,
} from "../workspace.ts";

export { StatsReport } from "@prddd/contract";
type Report = StatsReport;
const dims = ["category", "model", "reasoning", "harness"] as const;
export const statsOf = (
  all: ReadonlyArray<MetricTask>,
  judgments: ReadonlyArray<Judgment>,
  config: Config,
  options: { readonly category?: string; readonly since?: DateTime.Utc },
): Report => {
  const tasks = Array.filter(all, (t) =>
    Option.exists(
      Array.head(t.attempts),
      (first) =>
        (options.category === undefined || (t.category ?? "uncategorised") === options.category) &&
        (options.since === undefined ||
          DateTime.toEpochMillis(first.startedAt) >= DateTime.toEpochMillis(options.since)),
    ),
  );
  const groups = Array.map(metricsOf(tasks, dims, config.routing.catalog), (g) => {
    const category = g.category ?? "uncategorised",
      model = g.model ?? "unknown",
      reasoning = g.reasoning ?? "unknown",
      harness = g.harness ?? "unknown";
    const members = Array.filter(
      tasks,
      (t) =>
        Option.exists(
          Array.head(t.attempts),
          (a) =>
            (t.category ?? "uncategorised") === category &&
            a.model === model &&
            a.reasoning === reasoning &&
            (a.harness?.name ?? "unknown") === harness,
        ) &&
        (t.terminal || Option.exists(Array.last(t.attempts), (a) => a.outcome === "verified")),
    );
    const activities = Array.flatMap(members, (t) => Array.appendAll(t.attempts, t.usageEvents));
    const sum = (key: "input" | "cachedInput" | "cacheWrite" | "output" | "reasoning") => {
      const values = Array.filterMap(activities, (a) =>
        a.usage[key] === null ? Result.failVoid : Result.succeed(a.usage[key]),
      );
      return Array.isReadonlyArrayEmpty(values) ? null : Array.reduce(values, 0, (s, v) => s + v);
    };
    return {
      category,
      model,
      reasoning,
      harness,
      metrics: g.metrics,
      tokens: {
        input: sum("input"),
        cachedInput: sum("cachedInput"),
        cacheWrite: sum("cacheWrite"),
        output: sum("output"),
        reasoning: sum("reasoning"),
      },
      leftOutReasons: Array.dedupe(
        Array.filterMap(activities, (a) =>
          activityCostOf(a, config.routing.catalog) === null
            ? Result.succeed(a.route === "subscription" ? "subscription" : "unpriced")
            : Result.failVoid,
        ),
      ),
    };
  });
  const rows = Array.filterMap(judgments, (j) => {
    const r = j.recommendation;
    if (j.target.kind !== "task" || j.question !== "history" || r === undefined)
      return Result.failVoid;
    const id = j.target.id;
    const t = Option.getOrUndefined(Array.findFirst(tasks, (item) => item.id === id));
    if (t === undefined || !Array.isReadonlyArrayNonEmpty(t.attempts)) return Result.failVoid;
    const first = Array.headNonEmpty(t.attempts),
      last = Array.lastNonEmpty(t.attempts);
    const history = j.history;
    const chosen =
      history === undefined
        ? Option.none()
        : history.selectedHarness === undefined
          ? Array.get(history.candidates, history.explored ? 1 : 0)
          : Array.findFirst(
              history.candidates,
              (c) =>
                c.model === r.modelId &&
                c.reasoning === r.reasoning &&
                c.harness === history.selectedHarness,
            );
    const estimated = Option.filter(
      chosen,
      (c) => c.model === r.modelId && c.reasoning === r.reasoning,
    );
    const total = taskCostOf(t, config.routing.catalog);
    return Result.succeed({
      applied: r.applied,
      row: {
        task: id,
        from: r.alternative?.model ?? first.model,
        fromReasoning: r.alternative?.reasoning ?? first.reasoning,
        recommended: r.modelId,
        recommendedReasoning: r.reasoning,
        recommendedHarness: Option.getOrNull(
          Option.orElse(
            Option.map(chosen, (c) => c.harness),
            () => Option.fromUndefinedOr(history?.selectedHarness),
          ),
        ),
        ran: first.model,
        ranReasoning: first.reasoning,
        ranHarness: first.harness?.name ?? null,
        estimated: Option.getOrNull(Option.map(estimated, (x) => x.costPerVerified)),
        cost: total.unknown === 0 ? total.cost : null,
        attempts: Array.length(t.attempts),
        verified: last.outcome === "verified",
      },
    });
  });
  return {
    groups,
    routed: Array.filterMap(rows, (v) => (v.applied ? Result.succeed(v.row) : Result.failVoid)),
    shadow: Array.filterMap(rows, (v) => (v.applied ? Result.failVoid : Result.succeed(v.row))),
  };
};
const dollars = (n: number | null) => (n === null ? "unknown" : "$" + n.toFixed(2));
const pct = (n: number | null) => (n === null ? "unknown" : Math.round(100 * n) + "%");
export const statsLines = (report: Report) => {
  const categories = Array.flatMap(
    Record.toEntries(Array.groupBy(report.groups, (g) => g.category)),
    ([category, groups]) =>
      Array.appendAll(
        [
          category,
          "  model  reasoning  harness  tasks  cost/verified  first pass  hours  retry  escalate  terminal  cache  left out  tokens (input/output)",
        ],
        Array.map(groups, (g) => {
          const m = g.metrics;
          const reasons = Array.isReadonlyArrayEmpty(g.leftOutReasons)
            ? "none"
            : Array.join(g.leftOutReasons, ", ");
          return `  ${g.model}  ${g.reasoning}  ${g.harness}  ${m.tasks} tasks  ${dollars(m.costPerVerified)}  ${pct(m.firstPassRate)}  ${m.medianHoursToDone?.toFixed(1) ?? "unknown"}  ${m.retryRate.toFixed(2)}  ${m.escalationRate.toFixed(2)}  ${pct(m.terminalFailureRate)}  ${pct(m.cacheUtilization)}  ${m.leftOut.attempts} attempts (${reasons})  ${g.tokens.input ?? "unknown"}/${g.tokens.output ?? "unknown"}`;
        }),
      ),
  );
  const routes = Array.flatMap(["routed", "shadow"] as const, (name) =>
    Array.isReadonlyArrayEmpty(report[name])
      ? []
      : Array.prepend(
          Array.map(
            report[name],
            (r) =>
              `  ${r.task}  ${r.from} ${r.fromReasoning} → ${r.recommended} ${r.recommendedReasoning} ${r.recommendedHarness ?? "unknown"}  ran ${r.ran} ${r.ranReasoning} ${r.ranHarness ?? "unknown"}  estimated ${dollars(r.estimated)}  cost ${dollars(r.cost)}  (${r.attempts} attempts, ${r.verified ? "verified" : "unverified"})`,
          ),
          name,
        ),
  );
  return Array.appendAll(categories, routes);
};
const reviewLabels = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const filename = path.join(root, ".cairn", "cairn.db");
  if (!(yield* fs.exists(filename))) return [];
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const columns = yield* sql`select name from pragma_table_info('notes') where name='label'`;
    if (Array.isReadonlyArrayEmpty(columns)) return [];
    const rows =
      yield* sql`select task,label from notes where kind = 'review' and task is not null and label is not null`;
    return yield* Schema.decodeUnknownEffect(
      Schema.Array(Schema.Struct({ task: TaskId, label: Schema.fromJsonString(LabelledNote) })),
    )(rows);
  }).pipe(Effect.provide(SqliteClient.layer({ filename, readonly: true, disableWAL: true })));
});
export interface StatsFilters {
  readonly category?: string;
  readonly since?: DateTime.Utc;
}
export const statsReport = Effect.fn("statsReport")(function* (options: StatsFilters) {
  const [manifest, events, config, judgments] = yield* Effect.all([
    loadManifest,
    loadEvents,
    loadConfig,
    loadJudgments,
  ]);
  const byTask = Array.groupBy(events, (e) => e.taskId as string);
  const reviews = yield* reviewLabels;
  const labels = Array.groupBy(reviews, (row) => row.task as string);
  const tasks = Array.map(manifest.tasks, (t) => ({
    reviewLabels: Array.map(
      Option.getOrElse(Record.get(labels, t.id), () => []),
      (row) => row.label.label,
    ),
    ...t,
    ...attemptsFor(
      Option.getOrElse(Record.get(byTask, t.id), () => []),
      config.routing.catalog,
      config.attempts,
      t,
      t.humanGate.required,
    ),
  }));
  return statsOf(tasks, Option.getOrUndefined(judgments)?.judgments ?? [], config, options);
});
/** A `judge_examples` row, as far as the scores need it. */
const ExampleRow = Schema.Struct({
  answers: Schema.fromJsonString(
    Schema.Array(Schema.Struct({ answer: JudgmentSchema.fields.answer, question: Schema.String })),
  ),
  at: Schema.DateTimeUtcFromString,
  id: Schema.String,
  question: LabelQuestion,
  side: Schema.fromJsonString(Schema.Array(SideAnswer)),
  target: Schema.fromJsonString(JudgmentTarget),
  verdict: Verdict,
});

/** A `labels` row: a person's answer, as `prd label` wrote it. */
const LabelRow = Schema.Struct({
  actor: Schema.String,
  answer: Schema.fromJsonString(LabelAnswer),
  at: Schema.String,
  example: Schema.String,
  question: Schema.String,
});

/** The stored examples and person labels of `cairn.db`; none when it has no such tables. */
const readExamples = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const filename = path.join(root, CAIRN_DIRECTORY, "cairn.db");
  const none = { examples: [], labels: [] };
  // Neither a link to another database nor a missing one is opened: reading must create nothing.
  yield* checkDatabasePaths(root);
  if (!(yield* checkedEntry(root, path.join(CAIRN_DIRECTORY, "cairn.db"), "File", true)))
    return none;
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables =
      yield* sql`select name from sqlite_master where type = 'table' and name in ('judge_examples', 'labels')`;
    if (Array.length(tables) < 2) return none;
    const examples = yield* SqlSchema.findAll({
      Request: Schema.Void,
      Result: ExampleRow,
      execute: () =>
        sql`select id, target, question, verdict, answers, side, at from judge_examples order by at, rowid`,
    })(undefined);
    const labels = yield* SqlSchema.findAll({
      Request: Schema.Void,
      Result: LabelRow,
      execute: () =>
        sql`select example_id as example, question, answer, actor, at from labels order by at, id`,
    })(undefined);
    return { examples, labels };
  }).pipe(
    Effect.provide(SqliteClient.layer({ filename, readonly: true, disableWAL: true })),
    Effect.catchTag(["SqlError", "SchemaError"], Effect.die),
  );
});

/**
 * What the labels say about the judge (`prd stats --judge`): the stored examples, the labels
 * people gave them, and the labels the tasks' attempts settle, scored by `judgeStatsOf`.
 */
export const judgeStatsReport = Effect.gen(function* () {
  const [tasks, events, config] = yield* Effect.all([
    // A plan not approved yet has no manifest, hence no outcome to label.
    loadManifest.pipe(
      Effect.map((manifest): ReadonlyArray<ManifestTask> => manifest.tasks),
      Effect.catchTag("MissingFile", () => Effect.succeed<ReadonlyArray<ManifestTask>>([])),
    ),
    loadEvents,
    loadConfig,
  ]);
  const { examples, labels } = yield* readExamples;
  const targets = Record.fromIterableBy(examples, ({ id }) => id);
  const person = Array.getSomes(
    Array.map(labels, (row) =>
      Option.flatMap(Record.get(targets, row.example), ({ target }) =>
        Schema.decodeUnknownOption(Label)({
          actor: row.actor,
          answer: row.answer,
          at: row.at,
          example: row.example,
          question: row.question,
          reason: null,
          source: "person",
          target,
        }),
      ),
    ),
  );
  const judged = Array.map(examples, ({ at, id, question, target }): JudgedExample => ({
    at,
    id,
    question,
    target,
  }));
  // The attempts normal stats counts: each task's own model and gate, and its cost limits.
  const byTask = Array.groupBy(events, (event): string => event.taskId);
  const attempts = Record.fromIterableWith(tasks, (task) => [
    task.id,
    attemptsFor(
      Option.getOrElse(Record.get(byTask, task.id), () => []),
      config.routing.catalog,
      config.attempts,
      task,
      task.humanGate.required,
    ).attempts,
  ]);
  const outcome = outcomeLabelsOf(tasks, attempts, judged, events);
  return judgeStatsOf(
    Array.map(examples, (row): StatsExample => ({
      answer: Option.match(
        Array.findFirst(row.answers, ({ question }) => question === row.question),
        {
          onNone: () => ({ description: "the example holds no answer", unanswered: "Missing" }),
          onSome: ({ answer }) => answer,
        },
      ),
      id: row.id,
      question: row.question,
      side: row.side,
      target: row.target,
      verdict: row.verdict,
    })),
    effectiveLabelsOf(examples, person, outcome),
    {
      current: Array.map(
        Array.appendAll(SIDE_QUESTIONS.faithful, SIDE_QUESTIONS.inScope),
        ({ id, wording }) => `${id} ${sha256Of(wording)}`,
      ),
      thresholds: config.judge,
    },
  );
});

/** `prd stats --judge` as the lines it prints. */
export const judgeStatsLines = ({ questions }: JudgeStats): ReadonlyArray<string> => {
  const named = Array.map(questions, (entry) => ({
    entry,
    name: `${entry.target} ${entry.question}`,
  }));
  const width = Array.match(
    Array.map(named, ({ name }) => String.length(name)),
    {
      onEmpty: () => 0,
      onNonEmpty: (lengths) => Array.max(lengths, Order.Number),
    },
  );
  const body = Array.flatMap(named, ({ entry, name }) => {
    const sources = Array.join(
      Array.getSomes([
        Option.some(`person ${entry.person}`),
        Option.some(`outcome ${entry.outcome}`),
        entry.disputed === 0 ? Option.none() : Option.some(`disputed ${entry.disputed}`),
      ]),
      " · ",
    );
    const heading = `  ${String.padEnd(width)(name)}  ${entry.labels} labels (${sources})`;
    const rates = entry.rates;
    const split = rates === null ? [] : rates.split;
    const answers = Array.match(split, {
      onEmpty: () => 0,
      onNonEmpty: (rows) =>
        Array.max(
          Array.map(rows, ({ answer }) => String.length(answer)),
          Order.Number,
        ),
    });
    return Array.flatten([
      [
        rates === null
          ? `${heading}   rates at ${MIN_LABELS} labels`
          : `${heading}   agrees ${pct(rates.agreement)}${rates.unscored === 0 ? "" : ` (${rates.unscored} unscored)`}`,
      ],
      Array.map(
        split,
        (row) =>
          `    ${String.padEnd(answers)(row.answer)}  pass ${row.pass} · flag ${row.flag} · unsure ${row.unsure}`,
      ),
      Array.flatMap(entry.side, (side) => [
        `    side "${side.wording}"${side.earlier ? " (earlier wording)" : ""}`,
        `      when yes: label yes ${side.whenYes.yes} · no ${side.whenYes.no}    when no: label yes ${side.whenNo.yes} · no ${side.whenNo.no}`,
      ]),
    ]);
  });
  return Array.prepend(
    Array.isReadonlyArrayEmpty(body) ? ["  no labelled examples"] : body,
    "judge",
  );
};

/** `prd stats --judge` was given a filter it does not apply. */
export class JudgeStatsRefused extends Schema.TaggedError<
  JudgeStatsRefused,
  { readonly brand: unique symbol }
>()("JudgeStatsRefused", { reason: Schema.String }) {
  override get message() {
    return this.reason;
  }
}

export const judgeStats = Effect.fn("judgeStats")(function* (options: { readonly json: boolean }) {
  const report = yield* judgeStatsReport;
  if (options.json)
    yield* Schema.encodeEffect(Schema.fromJsonString(JudgeStats))(report).pipe(
      Effect.andThen(Console.log),
    );
  else
    yield* Effect.forEach(judgeStatsLines(report), (line) => Console.log(line), { discard: true });
  return report;
});

/** `prd stats --judge`, refusing the filters of the outcome report, which it does not apply. */
export const judgeStatsWith = (options: {
  readonly category: Option.Option<string>;
  readonly json: boolean;
  readonly since: Option.Option<string>;
}) =>
  Effect.filterOrFail(
    Effect.succeed(options),
    ({ category, since }) => Option.isNone(category) && Option.isNone(since),
    () =>
      new JudgeStatsRefused({
        reason:
          "prd stats --judge scores every labelled example: it takes neither --category nor --since",
      }),
  ).pipe(Effect.andThen(judgeStats(options)));

export const stats = Effect.fn("stats")(function* (
  options: StatsFilters & { readonly json: boolean },
) {
  const report = yield* statsReport(options);
  if (options.json)
    yield* Schema.encodeEffect(Schema.fromJsonString(StatsReport))(report).pipe(
      Effect.andThen(Console.log),
    );
  else yield* Effect.forEach(statsLines(report), (line) => Console.log(line), { discard: true });
  return report;
});
export const statsCommand = Command.make(
  "stats",
  {
    category: Flag.String("category").pipe(
      Flag.optional,
      Flag.withDescription("Show one category"),
    ),
    since: Flag.String("since").pipe(
      Flag.optional,
      Flag.withDescription("Count first attempts starting on or after this date"),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print the outcome report as JSON"),
    ),
    judge: Flag.Boolean("judge").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Score the judge against its labels instead of reporting outcomes"),
    ),
  },
  ({ category, since, json, judge }) =>
    judge
      ? judgeStatsWith({ category, json, since }).pipe(Effect.asVoid)
      : runOperation(statsOperation, {
          category: Option.getOrNull(category),
          since: Option.getOrNull(since),
        }).pipe(
          reportOperationError,
          Effect.flatMap((report) =>
            json
              ? Schema.encodeEffect(Schema.fromJsonString(StatsReport))(report).pipe(
                  Effect.andThen(Console.log),
                )
              : Effect.forEach(statsLines(report), (line) => Console.log(line), { discard: true }),
          ),
        ),
).pipe(Command.withDescription("Report local task outcomes and routing decisions"));
