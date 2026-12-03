import { JudgeFlagged, ToolFailure, toolFailure } from "../operations/tool-error.ts";
import { JudgmentTarget, Judgments } from "@prddd/contract";
import type { Config, Judgment, Manifest, ManifestTask, OperationError } from "@prddd/contract";
import { routingOf } from "@prddd/core/catalog";
import { inputsOf } from "@prddd/core/judging/questions";
import { activeJudge, policyOf, taskRecommendation, verdictOf } from "@prddd/core/judging/verdicts";
import { sectionsOf } from "@prddd/core/sections";
import {
  Array,
  Console,
  DateTime,
  Effect,
  FileSystem,
  Function,
  HashMap,
  Option,
  Path,
  Record,
  Schema,
  String,
  Struct,
} from "effect";
import { Command, Flag } from "effect/cli";

import { liveJudgeOperation } from "../operations/judge.ts";
import { errorOf, runOperation } from "../operations/run.ts";
import { reportOperationError } from "../operations/cli.ts";
import { WriteLog, writeFileAtomic } from "../write-log.ts";
import { replaceFile } from "../atomic-write.ts";
import { compareLive } from "../evaluate.ts";
import { Judge, JudgeError } from "../judge.ts";
import { MainCheckout } from "../main-checkout.ts";
import { checkedEntry } from "../operations/paths.ts";
import {
  CAIRN_DIRECTORY,
  UnreadableFile,
  loadConfig,
  loadManifest,
  loadPrd,
  loadSpec,
  loadSpecIndex,
} from "../workspace.ts";

export { JudgeFlagged } from "../operations/tool-error.ts";
/** What `judgePlan` takes: the two flags of `prd judge`. */
export interface JudgeOptions {
  /** Ignore previous judgments and ask again. */
  readonly fresh: boolean;
  /** Fail with `JudgeFlagged` when any judgment is a `flag`. */
  readonly strict: boolean;
}

const JudgmentsFile = Schema.fromJsonString(Judgments, { space: 2 });

/** `.cairn/judgments.json` as the file holds it: indented JSON ending in a newline. */
const judgmentsText = (judgments: Judgments) =>
  Schema.encodeEffect(JudgmentsFile)(judgments).pipe(
    Effect.map((text) => (String.endsWith("\n")(text) ? text : `${text}\n`)),
  );

/**
 * The `judgments.json` on disk, or none when there is not one. Anything but a regular file, such
 * as a symbolic link out of the checkout or a FIFO, is `UnreadableFile` and is not opened.
 */
const loadJudgments = Effect.fn("judge.loadJudgments")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const relative = path.join(CAIRN_DIRECTORY, "judgments.json");
  const file = path.join(root, relative);
  const present = yield* checkedEntry(root, relative, "File").pipe(
    Effect.catchDefect(() =>
      Effect.fail(new UnreadableFile({ file, reason: "expected a regular workspace file" })),
    ),
  );
  return present
    ? yield* fs
        .readFileString(file)
        .pipe(Effect.flatMap(Schema.decodeEffect(JudgmentsFile)), Effect.asSome)
    : Option.none<Judgments>();
});

/** The manifest task a target names, none for any other target. */
const taskOf = (target: JudgmentTarget, manifest: Manifest): Option.Option<ManifestTask> =>
  JudgmentTarget.match(target, {
    draft: () => Option.none(),
    file: () => Option.none(),
    prd: () => Option.none(),
    section: () => Option.none(),
    stack: () => Option.none(),
    task: ({ id }) => Array.findFirst(manifest.tasks, (task) => task.id === id),
  });

/**
 * A judgment's verdict and message under the current thresholds, from its answer alone, so a
 * kept judgment follows a changed `judge.pass`, `judge.flag` or `judge.minProbability`. A
 * task's `model`, `reasoning` and `category` answers are compared with the manifest's task, which `Judge`
 * does not see: a confident answer that differs is a `flag`. A judgment that split or routed
 * keeps what the checkpoint wrote.
 */
const reverdicted = (
  judgment: Judgment,
  manifest: Manifest,
  thresholds: Config["judge"],
): Judgment => {
  const task = Option.filter(
    taskOf(judgment.target, manifest),
    () =>
      judgment.question === "model" ||
      judgment.question === "reasoning" ||
      judgment.question === "category",
  );
  const { message, verdict } = verdictOf(
    judgment.question,
    judgment.answer,
    thresholds,
    Option.getOrUndefined(task),
  );
  return judgment.action === "none"
    ? Struct.evolve(judgment, { message: () => message, verdict: () => verdict })
    : judgment;
};

/** A file in `.cairn/` and the ID of the section a judgment points at in it. */
type Place = readonly [file: "prd.md" | "spec.md", id: string];

/**
 * Where a judgment points: a spec section, or the task's first spec section, in `spec.md`; a PRD
 * section's heading in `prd.md`; a file's own path; else the manifest.
 */
const placeOf = (
  { target }: Judgment,
  manifest: Manifest,
  lines: HashMap.HashMap<string, number>,
): string => {
  if (target.kind === "file") {
    return target.path;
  }
  const place = JudgmentTarget.match(target, {
    draft: () => Option.none<Place>(),
    file: () => Option.none<Place>(),
    prd: ({ id }) => Option.some<Place>(["prd.md", id]),
    section: ({ id }) => Option.some<Place>(["spec.md", id]),
    stack: () => Option.none<Place>(),
    task: () =>
      Option.map(
        Option.flatMap(taskOf(target, manifest), ({ specSections }) => Array.head(specSections)),
        (id): Place => ["spec.md", id],
      ),
  });
  return Option.match(
    Option.flatMap(place, ([file, id]) =>
      Option.map(HashMap.get(lines, id), (line) => `${CAIRN_DIRECTORY}/${file}:${line}`),
    ),
    { onNone: () => `${CAIRN_DIRECTORY}/manifest.json`, onSome: Function.identity },
  );
};

/**
 * A judgment as `prd judge` prints it: `file:line judge:<question> <verdict> <message>`. `lines`
 * holds the line of each section ID in `spec.md` and `prd.md`.
 */
export const formatJudgment = (
  judgment: Judgment,
  manifest: Manifest,
  lines: HashMap.HashMap<string, number>,
): string =>
  `${placeOf(judgment, manifest, lines)} judge:${judgment.question} ${judgment.verdict} ${judgment.message}`;

/**
 * Judges the spec and manifest in `.cairn/` (`spec.judging.cairn-judge`), writes
 * `judgments.json` and prints a line per `flag` or `unsure`. It changes nothing else. Previous
 * judgments are reused unless `fresh`. With `strict`, a `flag` fails with `JudgeFlagged`, after
 * the file is written. Returns the judgments.
 */
export const judgePlan = Effect.fn("judgePlan")(function* (options: JudgeOptions) {
  const judge = yield* Judge;
  const prd = yield* loadPrd;
  const spec = yield* loadSpec;
  const manifest = yield* loadManifest;
  const config = yield* loadConfig;
  // A fresh run asks everything again, so an old file that no longer decodes only loses its history.
  const saved = yield* options.fresh
    ? loadJudgments().pipe(Effect.catchTag("SchemaError", () => Effect.succeedNone))
    : loadJudgments();
  const previous = options.fresh ? Option.none<Judgments>() : saved;
  // The judge never asks `history`: `prd plan` records it, so the file keeps it for current tasks.
  const history = Array.filter(
    Option.match(saved, { onNone: () => [], onSome: Struct.get("judgments") }),
    (judgment) =>
      judgment.question === "history" && Option.isSome(taskOf(judgment.target, manifest)),
  );
  const index = Array.isReadonlyArrayNonEmpty(config.routing.catalog.models)
    ? yield* loadSpecIndex
    : Option.none();
  const tested = Array.isReadonlyArrayNonEmpty(config.routing.catalog.models)
    ? Option.getOrElse(Option.map(index, Struct.get("sections")), () => [])
    : undefined;
  const judged = yield* judge.judge(
    inputsOf(prd, spec, manifest, tested),
    Option.getOrElse(previous, (): Judgments => ({
      judgments: [],
      model: activeJudge(config.judge).model,
      version: 1,
    })),
  );
  const routing = activeJudge(config.judge).automaticRouting ? config.routing : routingOf(config);
  const at = yield* DateTime.now;
  const byTask = Array.groupBy(judged.judgments, (j): string =>
    j.target.kind === "task" ? j.target.id : "",
  );
  const provenance = Array.isReadonlyArrayNonEmpty(routing.catalog.models)
    ? {
        provider: config.judge.provider,
        policy: policyOf(routing.prefer),
        catalogVersion: routing.catalog.version,
      }
    : {};
  const attributed = { ...judged, ...provenance };
  const judgments = Struct.evolve(attributed, {
    judgments: (all) =>
      Array.map(all, (judgment) => {
        if (
          judgment.target.kind !== "task" ||
          (judgment.question !== "model" && judgment.question !== "reasoning")
        )
          return reverdicted(judgment, manifest, activeJudge(config.judge));
        const task = Option.getOrUndefined(taskOf(judgment.target, manifest));
        if (task === undefined || Array.isReadonlyArrayEmpty(routing.catalog.models))
          return reverdicted(
            judgment.recommendation === undefined
              ? judgment
              : { ...Struct.omit(judgment, ["recommendation"]), action: "none" },
            manifest,
            activeJudge(config.judge),
          );
        const peers = Array.filter(
          Option.getOrElse(Record.get(byTask, task.id), () => []),
          (j) => j.round === judgment.round,
        );
        const current = taskRecommendation(task, peers, { judge: config.judge, routing }, at);
        const base = Struct.omit(judgment, ["recommendation"]);
        if (current === undefined)
          return {
            ...base,
            action: "none" as const,
            verdict: "unsure" as const,
            message: "no eligible models",
          };
        const matches = current.model === task.model && current.reasoning === task.reasoning;
        return {
          ...base,
          action: "none" as const,
          recommendation: { ...current, applied: current.applied && matches },
          verdict: !current.applied
            ? ("unsure" as const)
            : matches
              ? ("pass" as const)
              : ("flag" as const),
          message: `recommended ${current.model} ${current.reasoning}; manifest uses ${task.model} ${task.reasoning}; ${current.policy}. ${Array.join(current.uncertainties, ", ")}`,
        };
      }),
  });

  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const written = Struct.evolve(judgments, { judgments: Array.appendAll(history) });
  const text = yield* judgmentsText(written);
  const target = path.join(root, CAIRN_DIRECTORY, "judgments.json");
  const recorder = yield* Effect.serviceOption(WriteLog);
  yield* Option.isSome(recorder)
    ? writeFileAtomic(target, text).pipe(Effect.provideService(WriteLog, recorder.value))
    : replaceFile(target, text);

  // Spec and PRD IDs have different prefixes, so one map holds the lines of both files.
  const lines = HashMap.fromIterable(
    Array.getSomes(
      Array.map(Array.appendAll(sectionsOf(spec), sectionsOf(prd)), (section) =>
        Option.map(Option.fromUndefinedOr(section.id), (id) => [id, section.line] as const),
      ),
    ),
  );
  const reported = Array.filter(judgments.judgments, ({ verdict }) => verdict !== "pass");
  yield* Effect.forEach(
    reported,
    (judgment) => Console.log(formatJudgment(judgment, manifest, lines)),
    {
      discard: true,
    },
  );

  const flags = Array.length(Array.filter(reported, ({ verdict }) => verdict === "flag"));
  return options.strict && flags > 0 ? yield* new JudgeFlagged({ flags }) : written;
});

/** The ids in `--tasks`: comma-separated, with the blanks left out. */
const taskIdsOf = (text: string) =>
  Array.filter(Array.map(String.split(text, ","), String.trim), String.isNonEmpty);

/**
 * A failure of `--compare` as the CLI reports it. A `JudgeError` keeps its message, which names the
 * model with no price or the task the manifest lacks; anything else is reported as an operation
 * would report it.
 */
const compareFailure = (error: unknown): OperationError =>
  errorOf(
    Schema.is(JudgeError)(error)
      ? new ToolFailure({
          code: "compare-failed",
          detail: error.message,
          hint: "Check --tasks, judge.evaluation and routing.catalog in .cairn/config.json.",
        })
      : toolFailure("compare-failed", "Check the judge configuration.")(error),
    [],
  );

/**
 * `prd judge --compare --tasks <ids>` (`spec.judging.comparing-decision-providers`): asks both
 * providers, within the budget, and records the requests in `cairn.db`. A person runs it: it is a
 * paid run, and no other command starts it.
 */
const compare = (tasks: Option.Option<string>) =>
  Option.match(tasks, {
    onNone: () =>
      Effect.fail(new JudgeError({ reason: "prd judge --compare needs --tasks <ids>" })),
    onSome: (ids) => compareLive(taskIdsOf(ids)),
  }).pipe(Effect.mapError(compareFailure), reportOperationError);

export const judgeCommand = Command.make(
  "judge",
  {
    fresh: Flag.Boolean("fresh").pipe(
      Flag.withDescription("Ignore previous judgments and ask again"),
      Flag.withDefault(false),
    ),
    strict: Flag.Boolean("strict").pipe(
      Flag.withDescription("Exit 1 when any judgment is a flag"),
      Flag.withDefault(false),
    ),
    compare: Flag.Boolean("compare").pipe(
      Flag.withDescription(
        "Ask TypeSafe and OpenAI the questions of the tasks in --tasks, record the answers in cairn.db and print them beside the manifest's. A paid run, limited by judge.evaluation",
      ),
      Flag.withDefault(false),
    ),
    tasks: Flag.optional(
      Flag.String("tasks").pipe(
        Flag.withDescription("With --compare: the task IDs to ask about, separated by commas"),
      ),
    ),
  },
  ({ compare: comparing, tasks, ...options }) =>
    comparing
      ? compare(tasks)
      : Option.isSome(tasks)
        ? Effect.fail(new JudgeError({ reason: "--tasks needs --compare" })).pipe(
            Effect.mapError(compareFailure),
            reportOperationError,
          )
        : // Progress is a line on standard error, so standard output keeps only the judgments.
          runOperation(liveJudgeOperation, options, (message) => Console.error(message)).pipe(
            reportOperationError,
          ),
).pipe(Command.withDescription("Judge the spec and manifest again and write judgments.json"));
