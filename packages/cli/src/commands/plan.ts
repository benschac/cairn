import {
  PlanningCheckpoint,
  TerminalTaskReview,
  WrittenFiles,
  pending,
  type PendingPlan,
} from "../operations/plan-state.ts";
import { WriteLog, writeFileAtomic } from "../write-log.ts";
import { settle } from "@prddd/core/statements";
import { pendingOf } from "../ask-statements.ts";
import type { ContinueInput } from "@prddd/contract";
import { createHash } from "node:crypto";

import {
  Config as ConfigSchema,
  Judgments,
  Reasoning,
  Manifest,
  PrdSectionId,
  Sha256Hex,
  Slug,
  SpecSectionId,
} from "@prddd/contract";
import type {
  Config as PrdddConfig,
  Judgment,
  JudgmentQuestion,
  ManifestTask,
  Section,
  SpecIndex,
  TaskDraft,
  TaskId,
  TaskStatus,
} from "@prddd/contract";
import {
  conflictOrder,
  conflictsOf,
  historyOf,
  hotspotsOf,
  orderingOf,
  orderingsOf,
} from "@prddd/core/conflicts";
import { gateOf } from "@prddd/core/gates";
import {
  changeQuestions,
  itemQuestions,
  inputsOf,
  prdSectionsBuiltBy,
} from "@prddd/core/judging/questions";
import { historyRoute } from "../refine.ts";
import { attemptsFor } from "@prddd/core/attempts";
import { eligibleOf, routingOf } from "@prddd/core/catalog";
import { policyOf, yesNoOf } from "@prddd/core/judging/verdicts";
import { lint, staleFindings } from "@prddd/core/lint";
import { partOf, refusalOf } from "@prddd/core/part";
import { manifestReviewMachine } from "@prddd/core/plan-prompt-machines";
import {
  bodyHashOf,
  cosmeticOf,
  replanDetailsOf,
  scopeOf,
  uncoveredItemsOf,
  uncoveredOf,
} from "@prddd/core/replan";
import { assignItemIds, assignSectionIds, sectionIdsOf } from "@prddd/core/section-ids";
import { sectionsOf } from "@prddd/core/sections";
import { derivedOf } from "@prddd/core/spec-index";
import { withItemMappings } from "@prddd/core/spec-merge";
import { stackOf } from "@prddd/core/stack";
import { withStackDiagram } from "@prddd/core/stack-diagram";
import type { Conflict } from "@prddd/core/conflicts";
import type { Item } from "@prddd/core/items";
import type { JudgingInputs } from "@prddd/core/judging/questions";
import type { Finding } from "@prddd/core/lint";
import type { Part } from "@prddd/core/part";
import type { Replan, StaleSection, UnmappedItem } from "@prddd/core/replan";
import {
  Array,
  ByteSize,
  Cause,
  Console,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  HashMap,
  HashSet,
  Layer,
  Number,
  Option,
  Order,
  Path,
  PlatformError,
  Predicate,
  Record,
  Ref,
  Result,
  Runtime,
  Schema,
  String,
  Stdio,
  Struct,
  Terminal,
  pipe,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { initialTransition, transition } from "xstate";

import {
  askStatements,
  draftCountOf,
  draftStatements,
  draftWarning,
  judgeDrafts,
  partsToDraft,
  targetsOf,
} from "../ask-statements.ts";
import { replaceFile } from "../atomic-write.ts";
import { layer as gitLayer } from "../git-live.ts";
import { Git } from "../git.ts";
import { hotspotLinesOf } from "../hotspots.ts";
import { ExampleStore, storeExamples } from "../examples.ts";
import { derivedStatusesOf } from "../load-trace.ts";
import { Judge, JudgeError, inputHashesOf } from "../judge.ts";
import type { AskedRequest } from "../judge.ts";
import { RunLog } from "../run-log.ts";
import { MainCheckout } from "../main-checkout.ts";
import { effortFor, livePlannerModels } from "../models.ts";
import { planDocuments, type PlanDocuments } from "../plan-documents.ts";
import { Planner, PlannerError } from "../planner.ts";
import { breakdownLines, breakdownOf } from "../print-run.ts";
import { changeLines, flagsOf, reportLines, targetName } from "../print-judgments.ts";
import { stackLines, totalsLine } from "../print-stack.ts";
import { refineWith } from "../refine.ts";
import { taskContextOf } from "../task-context.ts";
import type { RefineInput, Refined } from "../refine.ts";
import { editedOf, specIndexOf, specIndexText } from "../spec-index.ts";
import { mergeSections } from "../spec-merge.ts";
import {
  CAIRN_DIRECTORY,
  loadConfig,
  loadJudgments,
  loadEvents,
  loadManifest,
  loadPrd,
  loadSpec,
  loadSpecIndex,
} from "../workspace.ts";
import { formatFinding } from "./lint.ts";

/** `--respec` was passed, and a task has left `pending`: planning from nothing would discard its work. */
export class RespecRefused extends Schema.TaggedError<
  RespecRefused,
  { readonly brand: unique symbol }
>()("RespecRefused", { tasks: Schema.Array(Schema.String) }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `prd plan --respec is refused: ${Array.join(this.tasks, ", ")} left pending. Re-planning a started stack is not supported.`;
  }
  operationError() {
    return { code: "respec-refused", hint: "Plan again without --respec.", field: null };
  }
}

/** The tasks drafted have lint errors, so `manifest.json` was not written. */
export class ManifestRefused extends Schema.TaggedError<
  ManifestRefused,
  { readonly brand: unique symbol }
>()("ManifestRefused", { errors: Schema.Int }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `manifest.json was not written: lint found ${this.errors} ${this.errors === 1 ? "error" : "errors"}`;
  }
  operationError() {
    return {
      code: "manifest-refused",
      hint: "Fix what lint found in the spec, then plan again.",
      field: null,
    };
  }
}

/** `--source`, `--provider` or `--model` gave a planner config that does not decode. */
export class PlannerRefused extends Schema.TaggedError<
  PlannerRefused,
  { readonly brand: unique symbol }
>()("PlannerRefused", { reason: Schema.String }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `prd plan: ${this.reason}`;
  }
  operationError() {
    return {
      code: "planner-refused",
      hint: "Check the planner's source, provider and model.",
      field: null,
    };
  }
}

/** `prd plan <id>` named IDs it cannot plan, or `--respec` came with IDs: nothing was written. */
export class PartRefused extends Schema.TaggedError<
  PartRefused,
  { readonly brand: unique symbol }
>()("PartRefused", { lines: Schema.Array(Schema.String) }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return Array.join(this.lines, "\n");
  }
  operationError() {
    return { code: "part-refused", hint: "Name a PRD heading or list item.", field: null };
  }
}

export const JUDGING_SKIPPED =
  "Judging skipped: set TYPESAFE_API_KEY, or judge.gatewayTokenEnv for Cloudflare AI Gateway.";
export const UP_TO_DATE = "The plan is up to date.";
export const PART_UP_TO_DATE = "This part is up to date.";
export const NOT_PLANNED_YET = "Not planned yet:";
export const RESPEC_TAKES_NO_IDS = "--respec plans the whole spec from nothing and takes no IDs.";
export const DRAFT_QUESTION = "Draft tasks from this spec? [y/N]";
export const WRITE_QUESTION = "Write manifest.json? [y/N, set <task> <model> [reasoning]]";
export const EDIT_SPEC = "Edit .cairn/spec.md, then run prd plan again.";
export const SPEC_CHANGED =
  "The spec changed while tasks were being drafted. Run prd plan again to use the edited spec.";
/** How long an interrupted run waits for a fresh spec's index before it exits without one. */
export const INDEX_GRACE = Duration.seconds(30);
export const INDEX_NOT_SAVED =
  "Interrupted before .cairn/spec.json was saved, so nothing records which sections of .cairn/spec.md prddd generated. Run prd plan --respec to regenerate the spec.";

/** The branch tasks start from, until the PRD can name another. */
const BASE_BRANCH = "main";

/** The feature a plan has when its PRD's first heading gives no usable name. */
const FALLBACK_FEATURE = Schema.decodeSync(Slug)("plan");

const ManifestJson = Schema.fromJsonString(Manifest, { space: 2 });

/** The SHA-256 of the PRD's bytes, as the plan records it in the manifest. */
const prdHashOf = (prd: string) =>
  Sha256Hex.make(createHash("sha256").update(prd, "utf8").digest("hex"));
const JudgmentsText = Schema.fromJsonString(Judgments, { space: 2 });

/** The planner fields `--source`, `--provider` and `--model` replace for one run. */
export interface PlannerChoice {
  readonly model: string | undefined;
  readonly provider: PrdddConfig["planner"]["provider"] | undefined;
  readonly source: PrdddConfig["planner"]["source"] | undefined;
}

/** What `prd plan` was asked: `--spec`, `--yes`, `--respec`, `--accept`, `--dry-run` and the planner flags. */
export interface PlanOptions {
  /** A spec section whose PRD sections are accepted as they are now (`spec.planning.again`). It plans nothing. */
  readonly accept?: string | undefined;
  /** Run both steps in memory: ask nothing, write nothing, and print totals (`spec.planning.dry-run`). */
  readonly dryRun?: boolean;
  /** The PRD heading and list item IDs to plan, and what is under them (`spec.planning.planning-a-part`). None plans the whole PRD. */
  readonly part?: ReadonlyArray<string> | undefined;
  /** Planner fields that replace the config's for this run. */
  readonly planner?: PlannerChoice;
  readonly respec: boolean;
  readonly spec: boolean;
  readonly yes: boolean;
}

/** The planner of the config, as it is. */
const KEEP_PLANNER: PlannerChoice = { model: undefined, provider: undefined, source: undefined };

/**
 * `config.json` with the planner fields of `choice` laid over it, decoded again so a choice the
 * config would refuse (`--source api` with no model) is refused here, before any call.
 */
export const configOf = Effect.fn("plan.configOf")(function* (
  choice: PlannerChoice = KEEP_PLANNER,
) {
  const config = yield* loadConfig;
  const chosen = Record.filter(choice, Predicate.isNotUndefined);
  if (Record.isEmptyRecord(chosen)) {
    return config;
  }
  return yield* Schema.decodeEffect(ConfigSchema)({
    ...config,
    planner: { ...config.planner, ...chosen },
  }).pipe(Effect.mapError((error) => new PlannerRefused({ reason: error.message })));
});

/**
 * The file system of a dry run: reads see what the run has written, and a write is kept in memory
 * and never reaches the disk, so the steps read each other's files as they do in a real run.
 *
 * A run writes each file by staging it and renaming it into place (`replaceFile`), so the staging
 * calls are kept in memory too: a staging directory is only a name, `chmod` on a staged file does
 * nothing, and `rename` and `link` move what the run wrote. Asked to move or chmod a file the run
 * did not write, it dies rather than touch the disk.
 */
const simulated = Context.Reference<boolean>("@prddd/cli/plan/simulated", {
  defaultValue: () => false,
});
const inMemory = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const disk = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const written = yield* Ref.make(HashMap.empty<string, string>());
    const staged = yield* Ref.make(0);
    const kept = (path: string) => Effect.map(Ref.get(written), HashMap.get(path));
    /** What the run wrote at `path`; anything else is on disk, which a dry run leaves alone. */
    const own = (method: string, path: string) =>
      kept(path).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die(`A dry run cannot ${method} ${path}: it did not write it`),
            onSome: Effect.succeed,
          }),
        ),
      );
    const moved = (from: string, to: string, data: string) =>
      Ref.update(written, (files) => HashMap.set(HashMap.remove(files, from), to, data));
    const exists = (path: string) =>
      kept(path).pipe(
        Effect.flatMap(
          Option.match({ onNone: () => disk.exists(path), onSome: () => Effect.succeed(true) }),
        ),
      );
    return {
      ...disk,
      chmod: (path) => Effect.asVoid(own("chmod", path)),
      link: (from, to) =>
        own("link", from).pipe(
          Effect.flatMap((data) =>
            exists(to).pipe(
              Effect.filterOrFail(
                (taken) => !taken,
                () =>
                  PlatformError.systemError({
                    _tag: "AlreadyExists",
                    method: "link",
                    module: "FileSystem",
                    pathOrDescriptor: to,
                  }),
              ),
              Effect.andThen(Ref.update(written, HashMap.set(to, data))),
            ),
          ),
        ),
      makeTempDirectoryScoped: ({ directory = paths.sep, prefix = "" } = {}) =>
        Ref.updateAndGet(staged, (count) => count + 1).pipe(
          Effect.map((count) => paths.join(directory, `${prefix}dry-run-${count}`)),
        ),
      rename: (from, to) =>
        own("rename", from).pipe(Effect.flatMap((data) => moved(from, to, data))),
      exists,
      lstat: (path) =>
        kept(path).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => disk.lstat(path),
              onSome: (text) =>
                Effect.succeed<FileSystem.File.Info>({
                  type: "File",
                  size: ByteSize.bytes(Buffer.byteLength(text)),
                  mode: 0o100600,
                  dev: 0n,
                  nlink: Option.some(1n),
                  ino: Option.none(),
                  rdev: Option.none(),
                  uid: Option.none(),
                  gid: Option.none(),
                  mtime: Option.none(),
                  atime: Option.none(),
                  birthtime: Option.none(),
                  blksize: Option.none(),
                  blocks: Option.none(),
                }),
            }),
          ),
        ),
      readFileString: (path, encoding) =>
        kept(path).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => disk.readFileString(path, encoding),
              onSome: Effect.succeed,
            }),
          ),
        ),
      writeFileString: (path, data) => Ref.update(written, HashMap.set(path, data)),
    };
  }),
);

/** What a run planned, for the totals line of a dry run. */
interface Planned {
  readonly sectionIds?: ReadonlyArray<SpecSectionId>;
  readonly taskIds?: ReadonlyArray<ManifestTask["id"]>;
  readonly errors: number;
  readonly flags: number;
  /** The IDs a part run named, in document order; none for a run of the whole PRD. */
  readonly part: ReadonlyArray<string>;
  readonly sections: number;
  readonly tasks: number;
}

const nothingPlanned: Planned = { errors: 0, flags: 0, part: [], sections: 0, tasks: 0 };

/**
 * The feature's name for the manifest: the ID of the first heading of the PRD, without `prd.`,
 * which is already kebab-case.
 */
const featureOf = (sections: ReadonlyArray<Section>): Slug =>
  Array.findFirst(sections, (section) => Predicate.isNotUndefined(section.id)).pipe(
    Option.flatMapNullishOr((section) => section.id),
    Option.map(String.replace(/^prd\./u, "")),
    Option.map(String.replaceAll(".", "-")),
    Option.flatMap(Schema.decodeUnknownOption(Slug)),
    Option.getOrElse(() => FALLBACK_FEATURE),
  );

/** The person's answer to `question`, trimmed and in lowercase; the end of input is `""`. `--yes` answers `yes` without asking. */
export const reply = Effect.fn("plan.reply")(function* (question: string, yes: boolean) {
  if (yes) {
    return "yes";
  }
  const terminal = yield* Terminal.Terminal;
  yield* terminal.display(`${question} `);
  // The time the person takes to answer is the run's waiting time, not its model or local time.
  const answer = yield* terminal.readLine.pipe(
    RunLog.waited(question),
    Effect.catchTag("QuitError", () => Effect.succeed("")),
  );
  const trimmed = String.trim(answer);
  return String.startsWith("set ")(trimmed) ? trimmed : String.toLowerCase(trimmed);
});

/** Whether an answer is a yes: `y` or `yes`. Anything else, and the end of input, is no. */
const isYes = (answer: string) => Array.contains(["y", "yes"], answer);

/** A yes or no from the person. `--yes` answers yes without asking. */

/** The ordering `undo <n>` names at the task review (`spec.planning.conflict-ordering`). */
const undoOf = (answer: string): Option.Option<number> =>
  pipe(
    answer,
    String.match(/^undo\s+(\d+)$/u),
    Option.flatMap(Array.get(1)),
    Option.flatMap(Number.parse),
  );

/**
 * The judge of the judging checkpoints (`spec.judging.checkpoints`), when the run was given one.
 * It is asked for, not required (`spec.refactors.optional-services`): `prd plan` provides a
 * `Judge` only when `TYPESAFE_API_KEY` or `judge.gatewayTokenEnv` is set
 * (`Judge.whenConfigured`). Without one, the first call prints once that judging was skipped.
 */
const judging = Effect.fn("plan.judging")(function* (told: Ref.Ref<boolean>) {
  const judge = yield* Effect.serviceOption(Judge);
  const already = yield* Ref.getAndSet(told, true);
  if (Option.isNone(judge) && !already) {
    yield* Console.log(JUDGING_SKIPPED);
  }
  return judge;
});

/** A judge that failed does not stop the plan: it says so, and the planner's work stands as it was. */
const failedAs =
  <A>(unjudged: A) =>
  (error: JudgeError) =>
    Console.log(`Judging failed: ${error.message}`).pipe(Effect.as(unjudged));

const optionally = <A, E, R>(load: Effect.Effect<A, E | { readonly _tag: "MissingFile" }, R>) =>
  load.pipe(
    Effect.asSome,
    Effect.catchTag("MissingFile", () => Effect.succeedNone),
  );

/** Text that ends in one newline, as the files of `.cairn/` do. */
const withNewline = (text: string) => (String.endsWith("\n")(text) ? text : `${text}\n`);

/** What a step reads: the options, the PRD with its IDs, and the config. */
interface Inputs {
  readonly documents: PlanDocuments;
  readonly config: PrdddConfig;
  /** What judging has said in this run, in the order it said it. `judgments.json` keeps them. */
  readonly judged: Ref.Ref<ReadonlyArray<Judgment>>;
  readonly options: PlanOptions;
  /** The part of the PRD this run plans, when it was given IDs. */
  readonly part: Option.Option<Part>;
  readonly prd: string;
  readonly told: Ref.Ref<boolean>;
}

/** `--accept` named a section it cannot accept. */
export class AcceptRefused extends Schema.TaggedError<
  AcceptRefused,
  { readonly brand: unique symbol }
>()("AcceptRefused", { reason: Schema.String, section: Schema.String }) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    return `prd plan --accept ${this.section} is refused: ${this.reason}`;
  }
  operationError() {
    return {
      code: "accept-refused",
      hint: "Name a spec section that spec.json lists.",
      field: null,
    };
  }
}

/** `prd.md` with the IDs a part run gives it: the headings', then the list items' that ask for one. */
const withIds = (prd: string) => {
  const headings = assignSectionIds(prd, "prd");
  const items = assignItemIds(headings.markdown);
  return { added: Array.appendAll(headings.added, items.added), markdown: items.markdown };
};

/**
 * `prd.md` as the run reads it, with the IDs it gives, and the part the run was asked to plan. A
 * part run assigns item IDs as well, so an item whose `{#}` is filled in this run can be named. An
 * ID that names nothing, and `--respec` with IDs, are refused here, before anything is written.
 */
const identified = Effect.fn("plan.identified")(function* (
  options: PlanOptions,
  prdText: string,
  documents: PlanDocuments,
) {
  const given = Option.getOrElse(
    Option.fromUndefinedOr(options.part),
    (): ReadonlyArray<string> => [],
  );
  if (!Array.isReadonlyArrayNonEmpty(given)) {
    const { added, markdown } = assignSectionIds(prdText, "prd");
    return { added, markdown, part: Option.none<Part>() };
  }
  yield* Effect.filterOrFail(
    Effect.succeed(options.respec),
    (respec) => !respec,
    () => new PartRefused({ lines: [RESPEC_TAKES_NO_IDS] }),
  );
  const { added, markdown } = withIds(prdText);
  const { sections, items } = documents.prd(markdown);
  const part = yield* Effect.fromResult(partOf(sections, items, given)).pipe(
    Effect.mapError(({ unknown }) => new PartRefused({ lines: Array.map(unknown, refusalOf) })),
  );
  return { added, markdown, part: Option.some(part) };
});

/** The IDs of a part as plain strings, which is how statements' owners and findings name them. */
const idsOfPart = (part: Part) => HashSet.fromIterable<string>(part.ids);

/** The line both reviews of a part run open with: what was named and how much sits under it. */
const partLines = (part: Option.Option<Part>): ReadonlyArray<string> =>
  Option.match(part, {
    onNone: () => [],
    onSome: ({ ids, named }) => {
      const below = HashSet.size(ids) - Array.length(named);
      const noun = below === 1 ? "section" : "sections";
      const pronoun = Array.length(named) === 1 ? "it" : "them";
      return [
        `part: ${Array.join(named, ", ")}${below === 0 ? "" : ` (and ${below} ${noun} under ${pronoun})`}`,
      ];
    },
  });

/** The spec a part run starts when there is none: one heading, so the run writes no more of the spec than the part. */
const specStartOf = (prd: string): string =>
  withNewline(
    assignSectionIds(
      `# ${Option.match(
        Array.findFirst(sectionsOf(prd), (section) => section.level === 1),
        { onNone: () => "Plan", onSome: ({ title }) => title },
      )} spec`,
      "spec",
    ).markdown,
  );

/** `spec.json` of a spec that has no sections yet, which a part run narrows against when there is no spec. */
const NO_INDEX: SpecIndex = {
  manifest: `${CAIRN_DIRECTORY}/manifest.json`,
  prd: `${CAIRN_DIRECTORY}/prd.md`,
  sections: [],
  source: `${CAIRN_DIRECTORY}/spec.md`,
  tasks: [],
  version: 1,
};

const isPrdSectionId = Schema.is(PrdSectionId);

/**
 * The PRD sections and list items that no spec section covers, as `prd lint` counts them: a
 * section whose items are named is covered, and an item is covered when a key names it.
 * `replanOf`'s `uncovered` holds headings only, and its `unmappedItems` are planned only when no
 * candidate builds them (`spec.planning.again.mapping-items`), so a part run reads the items here,
 * or a part named by an item would plan nothing and lint would still refuse it.
 */
const uncoveredWithItems = (
  { sections: prdSections, items }: ReturnType<PlanDocuments["prd"]>,
  specSections: ReadonlyArray<Section>,
): ReadonlyArray<PrdSectionId> => {
  return Array.filter(
    Array.map(
      Array.appendAll(
        uncoveredOf(prdSections, specSections, items),
        uncoveredItemsOf(prdSections, specSections, items),
      ),
      ({ id }) => id,
    ),
    isPrdSectionId,
  );
};

/** The whole replan and the work inside the requested part, derived from the same file contents. */
const replanFor = (
  { part, prd, documents }: Pick<Inputs, "part" | "prd" | "documents">,
  spec: string,
  index: SpecIndex,
  manifest: Option.Option<Manifest>,
) => {
  const parsed = documents.prd(prd);
  const headings = documents.spec(spec);
  const { replan, staleness } = replanDetailsOf(
    parsed.sections,
    headings,
    parsed.items,
    index,
    manifest,
  );
  const scoped = Option.match(part, {
    onNone: () => replan,
    onSome: (found) =>
      scopeOf({ ...replan, uncovered: uncoveredWithItems(parsed, headings) }, found, index),
  });
  return { replan, scoped, staleness };
};

/**
 * Says which sections a part run left alone that the whole plan would have written again: they
 * implement the part and something outside it, and a PRD section they implement changed. Lint does
 * not report a section prddd could rewrite, so the run does.
 */
const reportMoved = Effect.fn("plan.reportMoved")(function* (
  spec: ReadonlyArray<Section>,
  whole: Replan,
  scoped: Replan,
) {
  const moved = HashSet.fromIterable<string>(
    Array.filter(scoped.staleSections, (id) => !Array.contains(whole.staleSections, id)),
  );
  const found = Array.filter(
    spec,
    ({ id }) => Predicate.isNotUndefined(id) && HashSet.has(moved, id),
  );
  yield* Effect.forEach(
    found,
    ({ id, line }) =>
      Console.log(
        formatFinding({
          file: "spec.md",
          line: Option.some(line),
          message: `${id} implements the part and sections outside it, and a PRD section it implements changed, so this run left it as it was. Update it if it needs it, then run prd plan --accept ${id}.`,
          rule: "stale-section",
          severity: "warning",
        }),
      ),
    { discard: true },
  );
});

/**
 * A finding that says a PRD section or item outside `part` is not planned, which a part run lets
 * through. Both unmapped rules begin their message with the ID.
 */
const notPlannedYet = (part: HashSet.HashSet<string>, finding: Finding) =>
  (finding.rule === "unmapped-section" || finding.rule === "unmapped-item") &&
  !HashSet.has(part, Array.headNonEmpty(String.split(finding.message, " ")));

/** Replaces one file in `.cairn/` atomically, so `prd serve` and an interrupted plan never see it half written. */
const writeCairn = Effect.fn("plan.write")(function* (name: string, content: string) {
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const target = path.join(root, CAIRN_DIRECTORY, name);
  const log = yield* Effect.serviceOption(WriteLog);
  const simulating = yield* simulated;
  if (!simulating && Option.isSome(log))
    yield* writeFileAtomic(target, content).pipe(Effect.provideService(WriteLog, log.value));
  else yield* replaceFile(target, content);
  const written = yield* Effect.serviceOption(WrittenFiles);
  if (Option.isSome(written))
    yield* Ref.update(
      written.value,
      Record.set(name, createHash("sha256").update(content).digest("hex")),
    );
});

/**
 * The sections and task checkpoints (`spec.judging.checkpoints`) over `input`, or `input` as it
 * is when there is no key or the judge fails. It records nothing: the caller names the draft
 * judgments by task once the stack has IDs, and then records them with `record`.
 */
const refined = Effect.fn("plan.refined")(function* ({ config, told }: Inputs, input: RefineInput) {
  const unjudged: Refined = { asked: [], drafts: input.drafts, judgments: [], spec: input.spec };
  const maybeJudge = yield* judging(told);
  return yield* Option.match(maybeJudge, {
    onNone: () => Effect.succeed(unjudged),
    onSome: (judge) =>
      refineWith(input, config).pipe(
        RunLog.step("judge"),
        Effect.provideService(Judge, judge),
        Effect.catchTag("JudgeError", failedAs(unjudged)),
      ),
  });
});

/**
 * What the fourth checkpoint asks: `built` of PRD sections, `ordered` of tasks, `oneFeature` of
 * the stack.
 */
const FOURTH_CHECKPOINT: ReadonlyArray<JudgmentQuestion> = ["built", "ordered", "oneFeature"];

/** What the fourth checkpoint judged and the requests that gave it. */
interface StackJudged {
  readonly asked: ReadonlyArray<AskedRequest>;
  readonly judgments: ReadonlyArray<Judgment>;
}

/**
 * The fourth checkpoint (`spec.judging.checkpoints`), asked of the manifest the plan would write:
 * `built` for each PRD section the new tasks implement, `ordered` for each new task,
 * and `oneFeature` for the stack. It only reports. A part run's stack lists only the part's
 * PRD sections, the feature this run builds.
 */
const stackJudged = Effect.fn("plan.stackJudged")(function* (
  { config, part, told }: Inputs,
  prd: string,
  spec: string,
  added: ReadonlyArray<ManifestTask>,
  addedInputs: Effect.Effect<JudgingInputs>,
) {
  const none: StackJudged = { asked: [], judgments: [] };
  const maybeJudge = yield* judging(told);
  return yield* Option.match(maybeJudge, {
    onNone: () => Effect.succeed(none),
    onSome: (judge) =>
      Effect.gen(function* () {
        const all = yield* addedInputs;
        const whole = all.stack;
        const built = HashSet.fromIterable<string>(prdSectionsBuiltBy(prd, spec, added));
        // A part run asks whether the stack builds the part's PRD sections, not the ones left for later.
        const stack = Option.match(part, {
          onNone: () => whole,
          onSome: (found) => {
            const ids = idsOfPart(found);
            return {
              ...whole,
              prdSections: Array.filter(whole.prdSections, ({ id }) => HashSet.has(ids, id)),
            };
          },
        });
        return yield* judge
          .judge(
            {
              prdSections: Array.filter(all.prdSections, ({ id }) => HashSet.has(built, id)),
              sections: [],
              stack,
              tasks: all.tasks,
            },
            { judgments: [], model: config.judge.model, version: 1 },
            { asks: (question) => Array.contains(FOURTH_CHECKPOINT, question) },
          )
          .pipe(
            Effect.map(({ asked, judgments }): StackJudged => ({ asked, judgments })),
            Effect.catchTag("JudgeError", failedAs(none)),
          );
      }),
  });
});

/**
 * `judgments` with each new task's earlier judgments given the hash `prd judge` computes for the
 * task. `refine` asked them of drafts before `stackOf`, when a task had no `others`; those
 * questions do not read `others`, so a judgment whose hash is the task's input with `others` left
 * empty holds for the input with them, and `prd judge` then keeps it instead of asking again. A
 * judgment asked of a different input, such as a dependency named by ID, keeps its hash.
 */
const restamped = Effect.fn("plan.restamped")(function* (
  { config }: Inputs,
  addedInputs: Effect.Effect<JudgingInputs>,
  judgments: ReadonlyArray<Judgment>,
) {
  const judged = HashSet.fromIterable(
    Array.filterMap(judgments, ({ question, target }) =>
      target.kind === "task" && question !== "ordered"
        ? Result.succeed(target.id)
        : Result.failVoid,
    ),
  );
  if (HashSet.isEmpty(judged)) {
    return judgments;
  }
  const all = yield* addedInputs;
  const tasks = Array.filter(all.tasks, ({ id }) => HashSet.has(judged, id));
  const byTask = (inputs: JudgingInputs) =>
    Effect.map(inputHashesOf(inputs, config), (hashes) =>
      HashMap.fromIterable(
        Array.filterMap(hashes, ({ hash, target }) =>
          target.kind === "task" ? Result.succeed([target.id, hash] as const) : Result.failVoid,
        ),
      ),
    );
  const only = { prdSections: [], sections: [], stack: all.stack };
  const final = yield* byTask(Struct.assign(only, { tasks }));
  const asked = yield* byTask(
    Struct.assign(only, {
      tasks: Array.map(tasks, (entry) =>
        Struct.evolve(entry, { input: (input) => Struct.evolve(input, { others: () => [] }) }),
      ),
    }),
  );
  return Array.map(judgments, (judgment) =>
    judgment.target.kind === "task" && judgment.question !== "ordered"
      ? Option.match(
          Option.all([
            HashMap.get(asked, judgment.target.id),
            HashMap.get(final, judgment.target.id),
          ]),
          {
            onNone: () => judgment,
            onSome: ([before, after]) =>
              judgment.inputHash === before
                ? Struct.evolve(judgment, { inputHash: () => after })
                : judgment,
          },
        )
      : judgment,
  );
});

/** Adds `judgments` to what this run has judged. */
/**
 * The judgments with one applied model choice per task: where history routing applied its choice
 * (`routing.adaptive`), it replaced the judge's, which is recorded as not applied.
 */
export const appliedOnce = (judgments: ReadonlyArray<Judgment>): ReadonlyArray<Judgment> => {
  const byHistory = HashMap.fromIterable(
    Array.filterMap(judgments, (judgment) =>
      judgment.recommendation?.source === "history" && judgment.recommendation.applied
        ? Result.succeed([targetName(judgment.target), judgment.recommendation] as const)
        : Result.failVoid,
    ),
  );
  return Array.map(judgments, (judgment) => {
    const { recommendation } = judgment;
    if (
      recommendation === undefined ||
      !recommendation.applied ||
      recommendation.source === "history"
    )
      return judgment;
    return Option.match(HashMap.get(byHistory, targetName(judgment.target)), {
      onNone: () => judgment,
      onSome: (history) =>
        Struct.assign(judgment, {
          action: "none" as const,
          recommendation: Struct.assign(recommendation, { applied: false }),
          message: `${judgment.message}; history routing applied ${history.model} ${history.reasoning} instead`,
        }),
    });
  });
};

const record = ({ judged }: Inputs, judgments: ReadonlyArray<Judgment>) =>
  Ref.update(judged, Array.appendAll(judgments));

/**
 * Writes `judgments.json`: what this run judged, and what the file already holds about anything
 * else, when the same model gave it. A judgment of this run replaces the file's for the same target
 * and question. A run that judged nothing leaves the file alone.
 */
const judgmentsText = Effect.fn("plan.judgmentsText")(function* ({ config, judged }: Inputs) {
  const current = yield* Ref.get(judged);
  if (Array.isReadonlyArrayEmpty(current)) {
    return undefined;
  }
  const previous = yield* loadJudgments;
  const asked = HashSet.fromIterable(
    Array.map(current, ({ question, target }) => `${targetName(target)} ${question}`),
  );
  const kept = Option.match(previous, {
    onNone: () => [],
    onSome: ({ judgments, model, catalogVersion, policy }) =>
      Array.filter(
        judgments,
        ({ question, target, recommendation }) =>
          target.kind !== "file" &&
          !HashSet.has(asked, `${targetName(target)} ${question}`) &&
          (recommendation?.source === "history" ||
            (model === config.judge.model &&
              (recommendation === undefined ||
                (catalogVersion === config.routing.catalog.version &&
                  policy === policyOf(config.routing.prefer) &&
                  (!recommendation.applied || config.judge.automaticRouting))))),
      ),
  });
  const text = yield* Schema.encodeEffect(JudgmentsText)({
    judgments: Array.appendAll(kept, current),
    provider: "typesafe",
    catalogVersion: config.routing.catalog.version,
    policy: policyOf(config.routing.prefer),
    model: config.judge.model,
    version: 1,
  });
  return withNewline(text);
});

const writeJudgments = Effect.fn("plan.writeJudgments")(function* (inputs: Inputs) {
  const text = yield* judgmentsText(inputs);
  if (text !== undefined) yield* writeCairn("judgments.json", text);
});

/** Each section of the spec as it was written: its ID, its line and the PRD sections it implements. */
const sectionLine = (section: Section) =>
  Array.join(
    Array.appendAll(
      [`${section.id}`, `${CAIRN_DIRECTORY}/spec.md:${section.line}`],
      Array.match(section.keys.implements, {
        onEmpty: () => [],
        onNonEmpty: (implemented) => [`implements ${Array.join(implemented, ", ")}`],
      }),
    ),
    "  ",
  );

/** The tasks of a manifest, none when there is no manifest. */
const tasksOf = (manifest: Option.Option<Manifest>): ReadonlyArray<ManifestTask> =>
  Option.match(manifest, { onNone: () => [], onSome: (existing) => existing.tasks });

/**
 * The status of each planned task, derived from Git and the events as `prd status` derives it: the
 * manifest stores none. A task it does not name is one this run adds, so `pending`.
 */
const statusesOf = Effect.fn("plan.statusesOf")(function* (manifest: Option.Option<Manifest>) {
  const statuses = yield* Option.match(manifest, {
    onNone: () => Effect.succeed(Record.empty<TaskId, TaskStatus>()),
    onSome: derivedStatusesOf,
  });
  return (id: TaskId): TaskStatus =>
    Option.getOrElse(Record.get(statuses, id), (): TaskStatus => "pending");
});

const isSpecSectionId = Schema.is(SpecSectionId);

/** The IDs of the spec sections in `spec`. */
const specIdsOf = (spec: string) => Array.filter(sectionIdsOf(spec), isSpecSectionId);

/** What `writeIndex` is told about `spec.json` as it is and what changes in it. */
interface IndexChange {
  /** Sections `Planner.index` reads again, because their body changed. */
  readonly changed: ReadonlyArray<SpecSectionId>;
  /** `spec.json` as it is on disk. A section it has keeps its entry. */
  readonly previous: Option.Option<SpecIndex>;
  /** Sections prddd writes or rewrites in this run. */
  readonly written: ReadonlyArray<SpecSectionId>;
  /** Sections prddd edited in place, whose `writtenFrom.body` is recorded again. */
  readonly rehashed?: ReadonlyArray<SpecSectionId> | undefined;
}

/** Writes `spec.json` for the `spec.md` on disk (`spec.contract.spec-index`). */
const writeIndex = Effect.fn("plan.writeIndex")(function* (
  prd: string,
  manifest: Option.Option<Manifest>,
  { changed, previous, rehashed, written }: IndexChange,
  snapshot: Option.Option<string> = Option.none(),
) {
  const spec = yield* Option.match(snapshot, {
    onNone: () => loadSpec,
    onSome: (text) => Effect.succeed(text),
  });
  const index = yield* specIndexOf({
    changed,
    rehashed,
    manifest: { tasks: tasksOf(manifest) },
    prd,
    previous,
    spec,
    written,
  });
  const text = yield* specIndexText(index);
  yield* writeCairn("spec.json", text);
});

/** `spec.json` as it is on disk, or the one `writeIndex` makes when there is none. */
const currentIndex = Effect.fn("plan.currentIndex")(function* (
  prd: string,
  manifest: Option.Option<Manifest>,
) {
  const previous = yield* loadSpecIndex;
  if (Option.isSome(previous)) {
    return previous.value;
  }
  yield* writeIndex(prd, manifest, { changed: [], previous, written: [] });
  return yield* Effect.flatMap(loadSpecIndex, (made) => Effect.fromOption(made).pipe(Effect.orDie));
});

/**
 * `currentIndex` for a part run, with an entry for every section of `spec.md`. A section a person
 * added has none, and `scopeOf` reads what a section implements from its entry, so no part would
 * own it and its task would never be drafted.
 */
const partIndex = Effect.fn("plan.partIndex")(function* (
  prd: string,
  manifest: Option.Option<Manifest>,
) {
  const index = yield* currentIndex(prd, manifest);
  const spec = yield* loadSpec;
  const known = HashSet.fromIterable<string>(Array.map(index.sections, ({ id }) => id));
  if (Array.every(specIdsOf(spec), (id) => HashSet.has(known, id))) {
    return index;
  }
  yield* writeIndex(prd, manifest, { changed: [], previous: Option.some(index), written: [] });
  return yield* Effect.flatMap(loadSpecIndex, (made) => Effect.fromOption(made).pipe(Effect.orDie));
});

/** The index a run reads: made complete for a part run, as it is on disk for any other. */
const indexFor = (part: Option.Option<Part>, prd: string, manifest: Option.Option<Manifest>) =>
  Option.isSome(part) ? partIndex(prd, manifest) : currentIndex(prd, manifest);

/** How many revisions of `prd.md` are searched for the body a spec section was written from. */
const PRD_REVISIONS = 50;

const PRD_PATH = `${CAIRN_DIRECTORY}/prd.md`;

/** `section` is the one `id` names. */
const isSection = (section: Pick<Section, "id">, id: string) => section.id === id;

/** A changed PRD section to ask about: its ID and the hash of the body its spec section was written from. */
interface Recorded {
  readonly id: PrdSectionId;
  readonly hash: string;
}

/**
 * The body each of `wanted` had when its spec section was written: the PRD section's body at the
 * newest of the last `PRD_REVISIONS` commits of `prd.md` where it hashes to `hash`
 * (`spec.planning.again.cosmetic-edits`). None when no revision matches, when there is no `Git`,
 * and when git cannot read the history: each counts the change as material.
 */
const oldBodiesOf = Effect.fn("plan.oldBodiesOf")(function* (wanted: ReadonlyArray<Recorded>) {
  const none = Array.map(wanted, () => Option.none<string>());
  const git = yield* Effect.serviceOption(Git);
  if (Option.isNone(git) || Array.isReadonlyArrayEmpty(wanted)) {
    return none;
  }
  const reader = git.value;
  const revisions = yield* reader
    .revisionsOf(PRD_PATH, PRD_REVISIONS)
    .pipe(Effect.catchTag("GitError", () => Effect.succeed([])));
  let found = none;
  // loop: stop reading older batches once the newest matching body for each request is known.
  for (const batch of Array.chunksOf(revisions, 4)) {
    const documents = yield* Effect.forEach(
      batch,
      (revision) =>
        reader.fileAt(PRD_PATH, revision).pipe(
          Effect.asSome,
          Effect.catchTag("GitError", () => Effect.succeedNone),
        ),
      { concurrency: "unbounded" },
    );
    // loop: parse the batch newest first and stop before parsing unneeded revisions.
    for (const document of Array.getSomes(documents)) {
      const sections = sectionsOf(document);
      found = Array.zipWith(wanted, found, ({ hash, id }, previous) =>
        Option.orElse(previous, () =>
          Option.map(
            Array.findFirst(
              sections,
              (section) => isSection(section, id) && bodyHashOf(section.body) === hash,
            ),
            ({ body }) => body,
          ),
        ),
      );
      if (Array.every(found, Option.isSome)) {
        return found;
      }
    }
  }
  return found;
});

/** A PRD section whose change the judge read as cosmetic, with the probability it gave `materialChange`. */
interface Cosmetic {
  readonly id: PrdSectionId;
  readonly probability: number;
}

/** The plan output's line for a section left unwritten because its PRD sections' changes look cosmetic. */
const cosmeticLine = (id: SpecSectionId, cosmetic: ReadonlyArray<Cosmetic>) =>
  `stale  ${id} (likely cosmetic: ${Array.join(
    Array.map(cosmetic, (found) => `${found.id}, ${Number.round(found.probability, 2)}`),
    "; ",
  )}), run prd plan --accept ${id}`;

/**
 * `replan` with the sections whose PRD changes look cosmetic left unwritten
 * (`spec.planning.again.cosmetic-edits`). Before `Planner.sections` writes the `rewritable`
 * sections again, the judge is asked `changeQuestions` once for each changed PRD section they
 * implement, comparing its body now with the body its spec section was written from, and once more
 * for each other body another section records. A PRD section all of whose bodies' `materialChange`
 * reads `no` is cosmetic, and `cosmeticOf` moves each section whose changed
 * PRD sections are all cosmetic to `staleSections`; the run prints a line for each. With no
 * judge, a judge that fails, or no old body found, `replan` is as it was.
 */
const withoutCosmetic = Effect.fn("plan.withoutCosmetic")(function* (
  inputs: Inputs,
  outOfDate: ReadonlyArray<StaleSection>,
  replan: Replan,
) {
  if (Array.isReadonlyArrayEmpty(replan.rewritable)) {
    return replan;
  }
  const maybeJudge = yield* judging(inputs.told);
  if (Option.isNone(maybeJudge)) {
    return replan;
  }
  const judge = maybeJudge.value;
  const rewriting = Array.filter(outOfDate, ({ id }) => Array.contains(replan.rewritable, id));
  // Each changed PRD section once for each body it was written from: two sections that implement
  // it can record different hashes.
  const wanted = Array.dedupeWith(
    Array.flatMap(rewriting, ({ changed, entry }) =>
      Array.filterMap(changed, (id) =>
        Option.match(Record.get(entry.writtenFrom.prd, id), {
          onNone: () => Result.failVoid,
          onSome: (hash): Result.Result<Recorded, void> => Result.succeed({ hash, id }),
        }),
      ),
    ),
    (a: Recorded, b: Recorded) => a.id === b.id && a.hash === b.hash,
  );
  const olds = yield* oldBodiesOf(wanted);
  const now = inputs.documents.prd(inputs.prd).sections;
  // A PRD section that was deleted, or whose old body was not found, is not asked about.
  const asked = Array.getSomes(
    Array.zipWith(wanted, olds, (recorded, old) =>
      Option.map(
        Option.all({
          before: old,
          current: Array.findFirst(now, (section) => isSection(section, recorded.id)),
        }),
        ({ before, current }) => ({
          input: { after: current.body, before, title: current.title },
          recorded,
        }),
      ),
    ),
  );
  if (Array.isReadonlyArrayEmpty(asked)) {
    return replan;
  }
  const outcomes = yield* judge
    .ask(
      changeQuestions,
      Array.map(asked, ({ input, recorded }) => ({ input, label: recorded.id })),
    )
    .pipe(Effect.catchTag("JudgeError", failedAs([])));
  const noes = Array.getSomes(
    Array.zipWith(asked, outcomes, ({ recorded }, { materialChange }) =>
      yesNoOf(materialChange, inputs.config.judge) === "no"
        ? Option.map(Result.getSuccess(materialChange), ({ probability }) => ({
            id: recorded.id,
            probability,
          }))
        : Option.none(),
    ),
  );
  // A PRD section is cosmetic when every body it was written from reads no; the line gives the
  // highest probability of a material change among them.
  const cosmetic = Array.filterMap(
    Array.dedupe(Array.map(wanted, ({ id }) => id)),
    (id): Result.Result<Cosmetic, void> => {
      const found = Array.filter(noes, (no) => no.id === id);
      return Array.length(found) === Array.length(Array.filter(wanted, (pair) => pair.id === id))
        ? Array.match(found, {
            onEmpty: () => Result.failVoid,
            onNonEmpty: (all) =>
              Result.succeed({
                id,
                probability: Array.max(
                  Array.map(all, ({ probability }) => probability),
                  Order.Number,
                ),
              }),
          })
        : Result.failVoid;
    },
  );
  const next = cosmeticOf(
    replan,
    HashSet.fromIterable(Array.map(cosmetic, ({ id }) => id)),
    outOfDate,
  );
  yield* Effect.forEach(
    Array.filter(rewriting, ({ id }) => !Array.contains(next.rewritable, id)),
    ({ changed, id }) =>
      Console.log(
        cosmeticLine(
          id,
          Array.filter(cosmetic, (found) => Array.contains(changed, found.id)),
        ),
      ),
    { discard: true },
  );
  return next;
});

/** A PRD item mapped to a spec section that builds it, with the probability the judge gave `buildsItem`. */
interface Mapping {
  readonly item: PrdSectionId;
  readonly probability: number;
  readonly section: SpecSectionId;
}

/** The plan output's line for an item added to a section's `Implements`. */
const mappedLine = ({ item, probability, section }: Mapping) =>
  `mapped ${item} → ${section} (${Number.round(probability, 2)})`;

/** The plan output's line for a human item that spec sections may build, which is never mapped. */
const humanItemLine = ({ candidates, item }: UnmappedItem) =>
  `not mapped ${item}: it is a human item, so name it in the Implements of ${Array.join(candidates, " or ")} by hand`;

/** Some spec section may already build the item. */
const hasCandidates = ({ candidates }: UnmappedItem) => Array.isReadonlyArrayNonEmpty(candidates);

/** What `mapItems` did: whether it wrote `spec.md` and `spec.json`, and the items to plan. */
interface ItemsMapped {
  /** Whether `spec.md` was written. */
  readonly mapped: boolean;
  /** Items no spec section builds: planned like an uncovered PRD section. */
  readonly planned: ReadonlyArray<PrdSectionId>;
}

/** A run that maps nothing: a first plan, `--respec`, or a part run with no spec yet. */
const NOTHING_MAPPED: ItemsMapped = { mapped: false, planned: [] };

/** How far a line is indented: the whitespace it starts with. */
const indentOf = (line: string) => String.length(line) - String.length(String.trimStart(line));

/** A line with nothing but whitespace on it. */
const isBlankLine = (text: string) => String.isEmpty(String.trim(text));

/** An item's `{#id}`, or a `{#}` asking for one, at the end of a line. */
const ITEM_ATTRIBUTE = /[ \t]*\{#[^}\s]*\}[ \t]*$/u;

/**
 * The source of the PRD item on 1-based line `line` of `prd`, as `itemQuestions` reads it: its
 * line and every line nested in it (items, `Done when:` statements, fenced examples), up to the
 * first line that is not blank and not indented deeper than the item. The item's indent is taken
 * off every line, and the `{#id}` attributes are left out.
 */
const itemSourceOf = (prd: string, line: number): string => {
  const lines = String.split(prd, "\n");
  const own = Option.getOrElse(Array.get(lines, line - 1), () => "");
  const depth = indentOf(own);
  const block = Array.prepend(
    Array.takeWhile(Array.drop(lines, line), (text) => isBlankLine(text) || indentOf(text) > depth),
    own,
  );
  return Array.join(
    Array.map(Array.reverse(Array.dropWhile(Array.reverse(block), isBlankLine)), (text) =>
      String.replace(ITEM_ATTRIBUTE, "")(isBlankLine(text) ? "" : String.slice(depth)(text)),
    ),
    "\n",
  );
};

/** What `mapItems` returns when it wrote nothing: only the items to plan. */
const unchanged = (planned: ReadonlyArray<PrdSectionId>): ItemsMapped => ({
  mapped: false,
  planned,
});

/** Whether the PRD item `id` is a human item (`Item.human`). */
const isHumanItem = (items: ReadonlyArray<Item>, id: PrdSectionId) =>
  Array.some(items, (item) => item.human && isSection(item, id));

/** A human item that spec sections may build: it is only reported, never asked about or planned. */
const reportedOnly = (items: ReadonlyArray<Item>, found: UnmappedItem) =>
  hasCandidates(found) && isHumanItem(items, found.item);

/**
 * Maps the PRD items given IDs after their section was planned (`spec.planning.again.mapping-items`).
 * For each of `unmapped` and each of its candidates the judge is asked `itemQuestions`:
 *
 * - `yes` for some candidates adds the item to each one's `Implements` (`withItemMappings`), writes
 *   `spec.md`, records each such section's body hash again in `spec.json` and prints a line.
 * - `no` for every candidate, or no candidate at all, plans the item: it is in `planned`.
 * - Anything else, no judge or a failed judge leaves the item as it is, and lint reports it.
 *
 * A human item with candidates is never asked about, since mapping it would gate the tasks of the
 * section; a line reports it.
 */
const mapItems = Effect.fn("plan.mapItems")(function* (
  inputs: Inputs,
  manifest: Option.Option<Manifest>,
  spec: string,
  index: SpecIndex,
  unmapped: ReadonlyArray<UnmappedItem>,
) {
  if (Array.isReadonlyArrayEmpty(unmapped)) return NOTHING_MAPPED;
  const { sections: prdSections, items } = inputs.documents.prd(inputs.prd);
  const alone = Array.map(
    Array.filter(unmapped, (found) => !hasCandidates(found)),
    ({ item }) => item,
  );
  const human = Array.filter(unmapped, (found) => reportedOnly(items, found));
  yield* Effect.forEach(human, (found) => Console.log(humanItemLine(found)), { discard: true });
  const specSections = inputs.documents.spec(spec);
  // One question for each candidate of each item that may be mapped.
  const asked = Array.flatMap(
    Array.filter(unmapped, (found) => hasCandidates(found) && !reportedOnly(items, found)),
    ({ candidates, item }: UnmappedItem) =>
      Array.getSomes(
        Array.map(candidates, (section: SpecSectionId) =>
          Option.map(
            Option.all({
              item: Array.findFirst(items, (found) => isSection(found, item)),
              target: Array.findFirst(specSections, (found) => isSection(found, section)),
            }),
            ({ item: text, target }) => ({
              input: {
                // The title of the heading the item is under; none when that heading has no ID.
                heading: Option.getOrElse(
                  Option.flatMap(Option.fromUndefinedOr(text.section), (under) =>
                    Option.map(
                      Array.findFirst(prdSections, (found) => isSection(found, under)),
                      ({ title }) => title,
                    ),
                  ),
                  () => "",
                ),
                item: itemSourceOf(inputs.prd, text.line),
                section: { body: target.body, files: target.keys.files, title: target.title },
              },
              item,
              section,
            }),
          ),
        ),
      ),
  );
  if (Array.isReadonlyArrayEmpty(asked)) {
    return unchanged(alone);
  }
  const maybeJudge = yield* judging(inputs.told);
  if (Option.isNone(maybeJudge)) {
    return unchanged(alone);
  }
  const outcomes = yield* maybeJudge.value
    .ask(
      itemQuestions,
      Array.map(asked, ({ input, item, section }) => ({ input, label: `${item} → ${section}` })),
    )
    .pipe(Effect.catchTag("JudgeError", failedAs([])));
  const answers = Array.zipWith(asked, outcomes, ({ item, section }, { buildsItem }) => ({
    answer: yesNoOf(buildsItem, inputs.config.judge),
    item,
    probability: Option.getOrElse(
      Option.map(Result.getSuccess(buildsItem), ({ probability }) => probability),
      () => 0,
    ),
    section,
  }));
  const mappings = Array.map(
    Array.filter(answers, ({ answer }) => answer === "yes"),
    ({ item, probability, section }): Mapping => ({ item, probability, section }),
  );
  // An item is planned when every candidate it was asked about reads no.
  const refused = Array.filterMap(unmapped, ({ candidates, item }) => {
    const mine = Array.filter(answers, (answer) => answer.item === item);
    return Array.isReadonlyArrayNonEmpty(candidates) &&
      Array.length(mine) === Array.length(candidates) &&
      Array.every(mine, ({ answer }) => answer === "no")
      ? Result.succeed(item)
      : Result.failVoid;
  });
  const planned = Array.appendAll(alone, refused);
  if (Array.isReadonlyArrayEmpty(mappings)) {
    return unchanged(planned);
  }
  const next = withItemMappings(spec, mappings, specSections);
  const mappedSections = Array.dedupe(Array.map(mappings, ({ section }) => section));
  const nextIndex = yield* specIndexOf({
    changed: mappedSections,
    manifest: { tasks: tasksOf(manifest) },
    prd: inputs.prd,
    previous: Option.some(index),
    rehashed: mappedSections,
    spec: next,
    written: [],
  });
  const indexText = yield* specIndexText(nextIndex);
  yield* writeCairn("spec.md", next);
  yield* writeCairn("spec.json", indexText);
  yield* Effect.forEach(mappings, (mapping) => Console.log(mappedLine(mapping)), { discard: true });
  return { mapped: true, planned };
});

/**
 * The mapping step of planning again (`spec.planning.again.mapping-items`), run before the
 * done-when statements so that an item it sends to planning has its statements drafted like any
 * uncovered PRD section. It reads the spec and index on disk; a run that plans the spec from
 * nothing, or a part run with no spec yet, maps nothing.
 */
const mapStep = Effect.fn("plan.mapStep")(function* (
  inputs: Inputs,
  manifest: Option.Option<Manifest>,
) {
  const { options, part, prd } = inputs;
  const existing = yield* optionally(loadSpec);
  if (options.respec || Option.isNone(existing)) {
    return NOTHING_MAPPED;
  }
  const spec = existing.value;
  const index = yield* indexFor(part, prd, manifest);
  return yield* mapItems(
    inputs,
    manifest,
    spec,
    index,
    replanFor(inputs, spec, index, manifest).scoped.unmappedItems,
  );
});

/** Step 1: writes `spec.md` from the PRD and prints its sections. Returns whether it wrote and how many sections it printed. */
const specStep = Effect.fn("plan.specStep")(function* (
  inputs: Inputs,
  manifest: Option.Option<Manifest>,
  items: ItemsMapped,
) {
  const { options, part, prd } = inputs;
  const existing = yield* optionally(loadSpec);
  if (Option.isNone(part) && (options.respec || Option.isNone(existing))) {
    const planner = yield* Planner;
    const drafted = yield* planner.spec(prd);
    // Every section has an ID before judging, since a section without one is not judged.
    const generated = withNewline(assignSectionIds(drafted, "spec").markdown);
    const checked = yield* refined(inputs, {
      drafts: [],
      existing: [],
      prd,
      spec: generated,
      specGenerated: true,
      written: specIdsOf(generated),
    });
    yield* storeExamples(checked.judgments, checked.asked);
    const spec = withNewline(checked.spec);
    yield* writeCairn("spec.md", spec);
    const shown = Array.filter(sectionsOf(spec), (section) => Predicate.isNotUndefined(section.id));
    yield* Effect.forEach(
      Array.appendAll(
        Array.map(shown, sectionLine),
        Array.appendAll(changeLines(checked.judgments), reportLines(checked.judgments)),
      ),
      (line) => Console.log(line),
      { discard: true },
    );
    yield* record(inputs, checked.judgments);
    // A respec replaces the manifest too, so the tasks of the one on disk are not the new spec's.
    const ids = specIdsOf(spec);
    const fresh = !options.spec && !options.respec && Option.isNone(manifest);
    // The index is saved first: it holds the provenance, and a judgments write that fails must
    // not lose it. `indexed` lets an interrupted run tell which of the two was not saved.
    const indexed = yield* Deferred.make<void>();
    const checkpoint = writeIndex(
      prd,
      options.respec ? Option.none() : manifest,
      {
        changed: [],
        previous: Option.none(),
        written: ids,
      },
      fresh ? Option.some(spec) : Option.none(),
    ).pipe(
      Effect.andThen(Deferred.succeed(indexed, undefined)),
      Effect.andThen(writeJudgments(inputs)),
    );
    const sections = Array.length(shown);
    if (fresh) {
      return {
        sections,
        sectionIds: ids,
        wrote: true,
        fresh: { checkpoint, indexed: Deferred.isDone(indexed) },
      };
    }
    yield* checkpoint;
    return { sections, sectionIds: ids, wrote: true };
  }
  // Planning again (`spec.planning.again`): the spec exists, so it is added to, never written from
  // nothing. A part run with no spec starts one with a heading, because writing the whole spec would
  // plan what was not named.
  const started = Option.isNone(existing);
  // `mapStep` has already mapped the items given IDs after their section was planned, so the spec
  // and index read here have the mappings made (`spec.planning.again.mapping-items`).
  const spec = Option.getOrElse(existing, () => specStartOf(prd));
  const index = started ? NO_INDEX : yield* indexFor(part, prd, manifest);
  const { replan: whole, scoped, staleness } = replanFor(inputs, spec, index, manifest);
  yield* Effect.forEach(
    staleFindings(staleness),
    (finding) => Console.log(formatFinding(finding)),
    {
      discard: true,
    },
  );
  yield* reportMoved(inputs.documents.spec(spec), whole, scoped);
  const replan = yield* withoutCosmetic(
    inputs,
    staleness.outOfDate,
    // A part run's `uncovered` already holds the part's items that are still unmapped, which it
    // plans as `spec.planning.planning-a-part` says; a mapped item has left it.
    Struct.evolve(scoped, {
      uncovered: (uncovered) => Array.dedupe(Array.appendAll(uncovered, items.planned)),
    }),
  );
  if (
    Array.isReadonlyArrayEmpty(replan.uncovered) &&
    Array.isReadonlyArrayEmpty(replan.rewritable)
  ) {
    return { sections: 0, sectionIds: [], wrote: items.mapped };
  }
  const rewriting = Array.filter(index.sections, (entry) =>
    Array.contains(replan.rewritable, entry.id),
  );
  const prdSections = Array.dedupe(
    Array.appendAll(
      replan.uncovered,
      Array.flatMap(rewriting, (entry) => entry.implements),
    ),
  );
  const planner = yield* Planner;
  const fragment = yield* planner.sections(
    prd,
    spec,
    prdSections,
    replan.rewritable,
    Option.getOrUndefined(Option.map(part, ({ ids }) => ids)),
  );
  const merged = mergeSections(spec, fragment, replan.rewritable);
  const before = HashSet.fromIterable<string>(sectionIdsOf(spec));
  /** The sections this run wrote or rewrote that `text` still has: judging may split one away. */
  const writtenIn = (text: string) => {
    const ids = specIdsOf(text);
    const present = HashSet.fromIterable<string>(ids);
    return Array.filter(
      Array.appendAll(
        Array.filter(ids, (id) => !HashSet.has(before, id)),
        merged.rewritten,
      ),
      (id) => HashSet.has(present, id),
    );
  };
  const assigned = withNewline(assignSectionIds(merged.markdown, "spec").markdown);
  const checked = yield* refined(inputs, {
    drafts: [],
    existing: [],
    prd,
    spec: assigned,
    specGenerated: false,
    written: writtenIn(assigned),
  });
  yield* storeExamples(checked.judgments, checked.asked);
  const next = withNewline(checked.spec);
  yield* writeCairn("spec.md", next);
  const written = writtenIn(next);
  const added = HashSet.fromIterable<string>(written);
  const printed = Array.filter(
    sectionsOf(next),
    (section) => Predicate.isNotUndefined(section.id) && HashSet.has(added, section.id),
  );
  yield* Effect.forEach(
    Array.flatten([
      partLines(part),
      Array.map(printed, sectionLine),
      changeLines(checked.judgments),
      reportLines(checked.judgments),
    ]),
    (line) => Console.log(line),
    { discard: true },
  );
  yield* record(inputs, checked.judgments);
  // A spec the run started has no index, so every section of it is indexed.
  yield* writeIndex(prd, manifest, {
    changed: started ? [] : editedOf(next, index),
    previous: started ? Option.none() : Option.some(index),
    written: started ? specIdsOf(next) : written,
  });
  yield* writeJudgments(inputs);
  return { sections: Array.length(printed), sectionIds: written, wrote: true };
});

/**
 * Writes `drawn`, the spec with the stack diagram drawn from a manifest, when it differs from
 * `spec`, and says so. Returns whether it wrote.
 */
const drawDiagram = Effect.fn("plan.drawDiagram")(function* (spec: string, drawn: string) {
  if (drawn === spec) {
    return false;
  }
  yield* writeCairn("spec.md", drawn);
  yield* Console.log(`Drew the stack diagram in ${CAIRN_DIRECTORY}/spec.md`);
  return true;
});

/** Draws the stack diagram of a manifest on disk again when `spec.md` has drifted from it. Returns whether it wrote. */
const redraw = Effect.fn("plan.redraw")(function* (prd: string, manifest: Option.Option<Manifest>) {
  if (Option.isNone(manifest)) {
    return false;
  }
  const spec = yield* loadSpec;
  const wrote = yield* drawDiagram(spec, withStackDiagram(spec, manifest.value));
  if (wrote) {
    // Only the lines of the sections moved: a section the drawing added is the one that is indexed.
    yield* writeIndex(prd, manifest, {
      changed: [],
      previous: yield* loadSpecIndex,
      written: [],
    });
  }
  return wrote;
});

/**
 * The spec sections to draft tasks for: every section on a first plan, and otherwise the ones
 * `spec.planning.again` names, read from the spec and index on disk. None when there is nothing to draft.
 */
const draftable = Effect.fn("plan.draftable")(function* (
  inputs: Inputs,
  manifest: Option.Option<Manifest>,
) {
  const { options, part, prd } = inputs;
  const spec = yield* loadSpec;
  // A part run drafts only for the sections that implement the part, the ones it just wrote among them.
  if (Option.isNone(part) && (options.respec || Option.isNone(manifest))) {
    return Option.some<ReadonlyArray<SpecSectionId>>(specIdsOf(spec));
  }
  const index = yield* indexFor(part, prd, manifest);
  return Option.map(
    Option.liftPredicate(
      replanFor(inputs, spec, index, manifest).scoped.untasked,
      Array.isReadonlyArrayNonEmpty,
    ),
    (ids): ReadonlyArray<SpecSectionId> => ids,
  );
});

/** A stack the task review shows: the manifest it would write, its spec, and what lint found. */
interface Reviewed {
  readonly drafted: Manifest;
  readonly drawn: string;
  readonly findings: ReadonlyArray<Finding>;
  /** Findings about what a part run leaves for later, which do not stop its write. */
  readonly later: ReadonlyArray<Finding>;
}

const noTasks = () => new PlannerError({ call: "tasks", reason: "The planner drafted no tasks." });

const printed = (lines: ReadonlyArray<string>) =>
  Effect.forEach(lines, (line) => Console.log(line), { discard: true });

/**
 * What the base branch's history says about its files, for the conflict scores
 * (`spec.planning.conflict-scores`). A repository git cannot read, such as one with no commit on
 * the base branch yet, has no history: every file then counts as one that rarely changes.
 */
const historyFor = Effect.fn("plan.history")(function* (baseBranch: string, config: PrdddConfig) {
  const git = yield* Git;
  return yield* git.history(baseBranch, config.conflicts.history).pipe(
    Effect.map(historyOf),
    Effect.catchTag("GitError", (error) =>
      Console.log(`Conflict history skipped: ${error.message}`).pipe(Effect.as(historyOf([]))),
    ),
  );
});

/** A pair as the conflicts block names it: the earlier task first. */
const pairOf = ({ earlier, later }: Conflict) => `${earlier} ↔ ${later}`;

/** How many of a stack's lint findings are errors, which refuse the write. */
const errorsOf = (state: Reviewed) =>
  Array.length(Array.filter(state.findings, (finding) => finding.severity === "error"));

/**
 * The conflicts block of the plan output (`spec.planning.conflict-ordering`): each high-scoring
 * pair, numbered for `undo <n>`, with its score, its reasons and what was done about it. None
 * when no pair scores high.
 */
const conflictLines = (
  conflicts: ReadonlyArray<Conflict>,
  stacked: ReadonlyArray<Conflict>,
): ReadonlyArray<string> => {
  const width = Array.reduce(conflicts, 0, (widest, conflict) =>
    Number.max(widest, String.length(pairOf(conflict))),
  );
  return Array.match(conflicts, {
    onEmpty: () => [],
    onNonEmpty: (listed) =>
      Array.prepend(
        Array.map(listed, (conflict, at) => {
          const done = Array.contains(stacked, conflict)
            ? `stacked ${conflict.later} on ${conflict.earlier}`
            : `recommend starting ${conflict.later} after ${conflict.earlier} lands`;
          return `  ${at + 1}  ${String.padEnd(width)(pairOf(conflict))}  ${conflict.score.score.toFixed(2)}  ${conflict.reason}: ${done}`;
        }),
        "conflicts",
      ),
  });
};

interface TaskProposal {
  readonly spec: string;
  readonly proposed: ReadonlyArray<TaskDraft>;
  /** When the draft was requested, where the run's `tasks` step begins. */
  readonly startedAt: DateTime.Utc;
}

/**
 * Records the run's one `tasks` step, from the draft request to now. On a fresh plan the index
 * checkpoint finishes between the draft and its review, so `RunLog.step` cannot wrap both.
 */
const recordTasksStep = (startedAt: DateTime.Utc) =>
  Effect.flatMap(DateTime.now, (ended) =>
    RunLog.record({
      kind: "step",
      seconds: Duration.toSeconds(DateTime.distance(startedAt, ended)),
      startedAt,
      step: "tasks",
    }),
  );

/**
 * Drafts tasks for `sectionIds` from `spec.md` as it is on disk, which a person may have edited at
 * the review. The planner is sent `taskContextOf` of the PRD and the spec, not the whole of either.
 */
const proposeTasks = Effect.fn("plan.proposeTasks")(function* (
  inputs: Inputs,
  kept: Option.Option<Manifest>,
  sectionIds: ReadonlyArray<SpecSectionId>,
) {
  const spec = yield* loadSpec;
  const planner = yield* Planner;
  const startedAt = yield* DateTime.now;
  const sent = taskContextOf(
    { markdown: inputs.prd, ...inputs.documents.prd(inputs.prd) },
    { markdown: spec, sections: inputs.documents.spec(spec) },
    sectionIds,
  );
  const proposed = yield* planner
    .tasks(
      sent.prd,
      sent.spec,
      sectionIds,
      tasksOf(kept),
      Option.getOrUndefined(Option.map(inputs.part, ({ ids }) => ids)),
    )
    .pipe(Effect.onError(() => recordTasksStep(startedAt)));
  return { spec, proposed, startedAt };
});

/** Judge, order and review the proposed tasks once the spec checkpoint is on disk. */
const tasksStep = Effect.fn("plan.tasksStep")(function* (
  inputs: Inputs,
  kept: Option.Option<Manifest>,
  { spec, proposed }: TaskProposal,
) {
  const { config, judged, options, part, prd } = inputs;
  const existing = tasksOf(kept);
  // A plan never pairs a new task with one that has finished, by the status Git and events give.
  const statusOf = yield* statusesOf(kept);
  const withStatus = (tasks: ReadonlyArray<ManifestTask>) =>
    Array.map(tasks, (task) => Struct.assign(task, { status: statusOf(task.id) }));
  // The task size and routing checkpoints shape the drafts before the stack orders them. The spec
  // on disk has its IDs, which step 1 gave it, so each draft's sections are found.
  const testedIndex = Array.isReadonlyArrayNonEmpty(config.routing.catalog.models)
    ? yield* loadSpecIndex
    : Option.none<SpecIndex>();
  const testedSections = Option.getOrElse(
    Option.map(testedIndex, Struct.get("sections")),
    () => [],
  );
  const checked = yield* refined(inputs, {
    testedSections,
    drafts: proposed,
    existing,
    prd,
    spec,
    specGenerated: false,
    written: [],
  });
  let drafts = checked.drafts;
  const { sections: prdSections, items } = inputs.documents.prd(prd);
  const sections = Array.appendAll(prdSections, inputs.documents.spec(spec));
  const feature = Option.match(kept, {
    onNone: () => featureOf(prdSections),
    onSome: (plan) => plan.feature,
  });
  const baseBranch = Option.match(kept, {
    onNone: () => BASE_BRANCH,
    onSome: (plan) => plan.baseBranch,
  });
  const gates = (draft: TaskDraft) => gateOf(draft, sections, config, [], items);
  // What a part run leaves for later does not stop its write: it is listed apart from what does.
  const inPart = Option.map(part, idsOfPart);
  const isLater = (finding: Finding) => Option.exists(inPart, (ids) => notPlannedYet(ids, finding));
  const reviewed = (ordered: Array.NonEmptyReadonlyArray<ManifestTask>): Reviewed => {
    // The hash is of the PRD text the planner was given, not a later read of the file.
    const drafted: Manifest = {
      baseBranch,
      feature,
      source: { prd: prdHashOf(prd) },
      tasks: ordered,
      version: 1,
    };
    // Every manifest write draws the stack diagram again, so lint reads the spec as it will be written.
    const drawn = withStackDiagram(spec, drafted);
    const found = lint(prd, drawn, Option.some(drafted), config);
    return {
      drafted,
      drawn,
      findings: Array.filter(found, (finding) => !isLater(finding)),
      later: Array.filter(found, isLater),
    };
  };
  /** The stack with `stacked` applied as conflict orderings; the drafts were placed once already, so it cannot fail. */
  const restacked = (stacked: ReadonlyArray<Conflict>) =>
    Effect.fromResult(
      stackOf(feature, drafts, gates, existing, Array.map(stacked, orderingOf)),
    ).pipe(Effect.filterOrFail(Array.isReadonlyArrayNonEmpty, noTasks), Effect.map(reviewed));
  const unordered = yield* Effect.fromResult(stackOf(feature, drafts, gates, existing));
  const fresh = Array.drop(unordered, Array.length(existing));
  yield* Effect.filterOrFail(Effect.succeed(fresh), Array.isReadonlyArrayNonEmpty, noTasks);
  const added = Array.length(fresh);
  const historyRouting = routingOf(config);
  const events = yield* loadEvents;
  const eventsByTask = Array.groupBy(events, (event): string => event.taskId);
  const outcomes = Array.map(existing, (task) => ({
    ...task,
    ...attemptsFor(
      Option.getOrElse(Record.get(eventsByTask, task.id), () => []),
      historyRouting.catalog,
      config.attempts,
      task,
      task.humanGate.required,
    ),
  }));
  const at = yield* DateTime.now;
  const historyJudgments: Array<Judgment> = [];
  drafts = Array.map(drafts, (draft) => {
    const task = Array.findFirst(fresh, (item) => item.title === draft.title);
    if (Option.isNone(task)) return draft;
    const sample = createHash("sha256").update(task.value.id).digest().readUInt32BE() / 2 ** 32;
    const judgment = historyRoute(task.value, historyRouting, outcomes, sample, at, prdHashOf(prd));
    historyJudgments.push(judgment);
    const recommendation = judgment.recommendation;
    return recommendation?.applied === true
      ? Struct.assign(draft, { model: recommendation.model, reasoning: recommendation.reasoning })
      : draft;
  });
  // High-scoring pairs among the new tasks are stacked or recommended before the stack is shown.
  const history = yield* historyFor(baseBranch, config);
  const orderings = orderingsOf(
    fresh,
    existing,
    conflictsOf(existing, fresh, history, config.conflicts, statusOf),
    config.conflicts,
  );
  const conflicts = Array.sort(
    Array.appendAll(orderings.applied, orderings.recommended),
    conflictOrder,
  );
  const first = yield* restacked(orderings.applied);
  // A judgment of a draft that became a task is named by the task's ID; one of a draft a split
  // replaced stays named by its title.
  const ids = HashMap.fromIterable(Array.map(fresh, (task) => [task.title, task.id] as const));
  const addedInputs = yield* Effect.cached(
    Effect.sync(() =>
      Struct.evolve(
        inputsOf(
          prd,
          first.drawn,
          first.drafted,
          Array.isReadonlyArrayNonEmpty(config.routing.catalog.models) ? testedSections : undefined,
        ),
        {
          tasks: (tasks) => Array.drop(tasks, Array.length(existing)),
        },
      ),
    ),
  );
  const stack = yield* stackJudged(
    inputs,
    prd,
    first.drawn,
    Array.drop(first.drafted.tasks, Array.length(existing)),
    addedInputs,
  ).pipe(RunLog.step("judge"));
  const retargeted = Array.appendAll(
    Array.map(
      Array.appendAll(
        checked.judgments,
        Array.filter(historyJudgments, (j) => j.recommendation !== undefined),
      ),
      (judgment) =>
        judgment.target.kind === "draft"
          ? Option.match(HashMap.get(ids, judgment.target.title), {
              onNone: () => judgment,
              onSome: (id) =>
                Struct.evolve(judgment, { target: () => ({ id, kind: "task" as const }) }),
            })
          : judgment,
    ),
    stack.judgments,
  );
  const judgments = yield* restamped(inputs, addedInputs, appliedOnce(retargeted)).pipe(
    Effect.catchTag("JudgeError", failedAs(retargeted)),
  );
  // The tasks have their IDs now, and the review is not shown yet: the examples are stored under them.
  yield* storeExamples(
    judgments,
    Array.appendAll(
      Array.map(checked.asked, (request) =>
        request.target.kind === "draft"
          ? Option.match(HashMap.get(ids, request.target.title), {
              onNone: () => request,
              onSome: (id) => Struct.assign(request, { target: { id, kind: "task" as const } }),
            })
          : request,
      ),
      stack.asked,
    ),
  );
  yield* record(inputs, judgments);
  const old = HashSet.fromIterable(Array.map(existing, (task) => task.id));
  const shown = (state: Reviewed) =>
    Array.flatten([
      stackLines(withStatus(state.drafted.tasks), { isNew: (task) => !HashSet.has(old, task.id) }),
      Array.map(state.findings, formatFinding),
      Array.match(state.later, {
        onEmpty: () => [],
        onNonEmpty: (left) => Array.prepend(Array.map(left, formatFinding), NOT_PLANNED_YET),
      }),
    ]);
  const hotspots = yield* hotspotLinesOf(
    hotspotsOf(existing, fresh, config.conflicts, statusOf),
    first.drafted.tasks,
    first.drawn,
  );
  const assignments = Array.dedupeWith(
    Array.filter(judgments, (j) => j.recommendation !== undefined),
    (a: Judgment, b: Judgment) =>
      targetName(a.target) === targetName(b.target) &&
      a.recommendation?.source === b.recommendation?.source,
  );
  const otherJudgments = Array.filter(judgments, (j) => j.recommendation === undefined);
  yield* printed(
    Array.flatten([
      partLines(part),
      Array.map(
        Array.filter(historyJudgments, (j) => j.recommendation === undefined),
        Struct.get("message"),
      ),
      changeLines(otherJudgments),
      Array.map(
        assignments,
        (j) =>
          `routing ${targetName(j.target)}: ${j.message}. Evidence: ${Array.join(j.recommendation?.evidence ?? [], "; ")}`,
      ),
      conflictLines(conflicts, orderings.applied),
      Array.match(hotspots, {
        onEmpty: () => [],
        onNonEmpty: (lines) => Array.prepend(lines, "hotspots"),
      }),
      shown(first),
      reportLines(otherJudgments),
    ]),
  );
  const everything = yield* Ref.get(judged);
  const planned: Omit<Planned, "part"> = {
    errors: errorsOf(first),
    flags: flagsOf(everything),
    sections: 0,
    tasks: added,
    taskIds: Array.map(fresh, (task) => task.id),
  };
  if (options.dryRun === true) {
    return planned;
  }
  /** What approving `current` writes, in the order step 11 of `spec.planning.cairn-plan` writes it. */
  const writesOf = (current: Reviewed) =>
    Effect.gen(function* () {
      const previous = yield* loadSpecIndex;
      const index = yield* specIndexOf({
        prd,
        spec: current.drawn,
        manifest: current.drafted,
        previous,
        written: [],
        changed: Option.match(previous, {
          onNone: () => [],
          onSome: (prior) => editedOf(current.drawn, prior),
        }),
      });
      const indexText = yield* specIndexText(index);
      const encoded = yield* Schema.encodeEffect(ManifestJson)(current.drafted);
      const judgmentsFile = yield* judgmentsText(inputs);
      const writes: Array<PendingPlan["writes"][number]> = [
        { file: "manifest.json", text: withNewline(encoded) },
      ];
      if (current.drawn !== spec) writes.push({ file: "spec.md", text: current.drawn });
      writes.push({ file: "spec.json", text: indexText });
      if (judgmentsFile !== undefined) writes.push({ file: "judgments.json", text: judgmentsFile });
      return writes;
    });
  /** The task decision, holding what approving `current` writes. */
  const checkpoint = (current: Reviewed) =>
    Effect.gen(function* () {
      if (errorsOf(current) > 0) return yield* new ManifestRefused({ errors: errorsOf(current) });
      const writes = yield* writesOf(current);
      const reviewedJudgments = yield* Ref.get(judged);
      return yield* new PlanningCheckpoint({
        state: pending(
          {
            checkpoint: "tasks",
            stack: Array.join(
              stackLines(withStatus(current.drafted.tasks), {
                isNew: (task) => !HashSet.has(old, task.id),
              }),
              "\n",
            ),
            judged: Array.appendAll(changeLines(reviewedJudgments), reportLines(reviewedJudgments)),
            lint: current.findings,
            new: Array.map(fresh, (task) => task.id),
          },
          { writes, judgments: reviewedJudgments },
        ),
      });
    });
  // Without a terminal the review is the decision itself; the terminal shows the stack, takes its
  // undo and set answers, then hands its final answer to the loop with the decision.
  const terminalReview = yield* Effect.serviceOption(TerminalTaskReview);
  if (Option.isNone(terminalReview)) return yield* checkpoint(first);
  let [review] = initialTransition(manifestReviewMachine);
  let stacked = orderings.applied;
  let current = first;
  let overrides = HashMap.empty<TaskId, Pick<ManifestTask, "model" | "reasoning">>();
  // loop: the reviewer can undo and inspect the new stack any number of times before deciding.
  while (review.value === "reviewing" || review.value === "undoing") {
    if (review.value === "reviewing") {
      const errors = errorsOf(current);
      if (errors > 0) {
        return yield* new ManifestRefused({ errors });
      }
      const answer = yield* reply(WRITE_QUESTION, options.yes);
      if (answer === "set" || String.startsWith("set ")(answer)) {
        const [, taskId, name, effort, extra] = String.split(answer, /\s+/u);
        const task = Option.getOrUndefined(
          Array.findFirst(
            current.drafted.tasks,
            (item) => item.id === taskId && !HashSet.has(old, item.id),
          ),
        );
        const routing = routingOf(config);
        const model = Option.getOrUndefined(
          Array.findFirst(
            eligibleOf(routing.catalog, routing.access, routing.harnesses),
            (item) => item.name === name,
          ),
        );
        const reasoning = effort ?? task?.reasoning;
        if (task === undefined || name === undefined || extra !== undefined) {
          yield* Console.log("Use set <new task id> <model> [reasoning].");
        } else if (model === undefined) {
          yield* Console.log(`${name} is not eligible for this runner's access and harnesses.`);
        } else if (
          !Schema.is(Reasoning)(reasoning) ||
          !Array.contains(model.reasoning, reasoning)
        ) {
          yield* Console.log(`${name} supports ${Array.join(model.reasoning, ", ")} reasoning.`);
        } else {
          overrides = HashMap.set(overrides, task.id, { model: name, reasoning });
          drafts = Array.map(drafts, (d) =>
            d.title === task.title ? Struct.assign(d, { model: name, reasoning }) : d,
          );
          current = yield* restacked(stacked);
          yield* printed(shown(current));
        }
        continue;
      }
      const event = Option.match(undoOf(answer), {
        onNone: () => ({ type: isYes(answer) ? ("accepted" as const) : ("declined" as const) }),
        onSome: (number) => ({ type: "undoRequested" as const, number }),
      });
      [review] = transition(manifestReviewMachine, review, event);
    } else {
      const n = review.context.number;
      const undone = Option.filter(Array.get(conflicts, n - 1), (pair) =>
        Array.contains(stacked, pair),
      );
      if (Option.isNone(undone)) {
        yield* Console.log(`There is no stacking ${n} to undo.`);
      } else {
        const { earlier, later } = undone.value;
        // An ordering can need the chain the undone one made, so the rest are checked again.
        const rechecked = orderingsOf(
          fresh,
          existing,
          Array.filter(stacked, (conflict) => conflict !== undone.value),
          config.conflicts,
        );
        stacked = rechecked.applied;
        current = yield* restacked(stacked);
        yield* printed(
          Array.flatten([
            [`Undid ${n}: ${later} no longer stacks on ${earlier}.`],
            Array.map(
              rechecked.recommended,
              (dropped) =>
                `stacking ${later} on ${earlier} is undone, so ${dropped.later} no longer stacks on ${dropped.earlier} either.`,
            ),
            shown(current),
          ]),
        );
      }
      [review] = transition(manifestReviewMachine, review, { type: "undoFinished" });
    }
  }
  if (review.value === "accepted") {
    yield* Ref.update(
      judged,
      Array.map((j) => {
        if (j.target.kind !== "task" || (j.question !== "model" && j.question !== "reasoning"))
          return j;
        const task = Option.getOrUndefined(HashMap.get(overrides, j.target.id));
        if (task === undefined) return j;
        if (j.recommendation === undefined) {
          if (
            j.action !== "routed" ||
            !("label" in j.answer) ||
            j.answer.label === task[j.question]
          )
            return j;
          return {
            ...j,
            action: "none" as const,
            message: `Reviewer selected ${task[j.question]}; judge recommended ${j.answer.label}.`,
          };
        }
        if (task.model === j.recommendation.model && task.reasoning === j.recommendation.reasoning)
          return j;
        return {
          ...j,
          action: "none" as const,
          recommendation: { ...j.recommendation, applied: false },
          message: `Reviewer selected ${task.model} ${task.reasoning}; judge recommended ${j.recommendation.model} ${j.recommendation.reasoning}.`,
        };
      }),
    );
  }
  yield* Ref.set(terminalReview.value, review.value === "accepted" ? "yes" : "no");
  // A review declined at the terminal ends the run: it stores no decision that a later yes could
  // approve, and builds no write set, so no index either.
  if (review.value !== "accepted") return planned;
  return yield* checkpoint(current);
});

/** The IDs of the tasks whose derived status has left `pending`: running, blocked, failed, done or landed. */
const startedOf = Effect.fn("plan.startedOf")(function* (manifest: Option.Option<Manifest>) {
  const statusOf = yield* statusesOf(manifest);
  return Array.filter(
    Array.map(tasksOf(manifest), (task) => task.id),
    (id) => statusOf(id) !== "pending",
  );
});

/** Refuses `--respec` when a task has left `pending`, by the status Git and the events give it. */
const refuseRestart = (options: PlanOptions, manifest: Option.Option<Manifest>) =>
  options.respec
    ? Effect.filterOrFail(
        startedOf(manifest),
        Array.isReadonlyArrayEmpty,
        (tasks) => new RespecRefused({ tasks }),
      )
    : Effect.void;

/**
 * Whether this run will call the planner, so the command builds the model only then: a plan that
 * is up to date, a run that stops at an existing spec and a refused `--respec` need none. A run
 * that may ask is counted as one that does. Refuses `--respec` as `plan` would.
 */
export const needsPlanner = Effect.fn("plan.needsPlanner")(function* (
  options: PlanOptions,
  documents = planDocuments(),
) {
  if (Predicate.isNotUndefined(options.accept)) {
    return false;
  }
  const manifest = yield* optionally(loadManifest);
  yield* refuseRestart(options, manifest);
  // The IDs of a part run are checked first, so a wrong one is refused before a model is built.
  if (
    Array.isReadonlyArrayNonEmpty(Option.getOrElse(Option.fromUndefinedOr(options.part), () => []))
  ) {
    yield* Effect.flatMap(loadPrd, (text) => identified(options, text, documents));
  }
  const spec = yield* optionally(loadSpec);
  const generating = options.respec || Option.isNone(spec);
  const drafting = (options.respec || Option.isNone(manifest)) && !options.spec;
  if (generating || drafting) {
    return true;
  }
  // Planning again: the planner is needed to write sections, to draft tasks, or to index a section
  // `spec.json` does not have yet. The PRD is read with the IDs `plan` is about to give it.
  const index = yield* loadSpecIndex;
  const prdText = yield* loadPrd;
  const { markdown: prd, part } = yield* identified(options, prdText, documents);
  return Option.match(Option.all({ index, spec }), {
    onNone: () => true,
    onSome: ({ index: written, spec: text }) => {
      const { scoped: replan } = replanFor({ documents, part, prd }, text, written, manifest);
      const drawn = Option.match(manifest, {
        onNone: () => text,
        onSome: (plan) => withStackDiagram(text, plan),
      });
      const indexedTitles = Record.fromEntries(
        Array.map(written.sections, ({ id, title }) => [id, title] as const),
      );
      return (
        Array.isReadonlyArrayNonEmpty(replan.uncovered) ||
        Array.isReadonlyArrayNonEmpty(replan.rewritable) ||
        // An item given an ID after its section was planned may be mapped, which indexes the
        // section again, or planned. A human item a section may build is only reported.
        Array.some(
          replan.unmappedItems,
          (found) => !reportedOnly(documents.prd(prd).items, found),
        ) ||
        // A diagram redraw refreshes indexed prose for any renamed section.
        Array.some(
          documents.spec(drawn),
          ({ id, title }: Section) =>
            isSpecSectionId(id) &&
            !Option.exists(
              Record.get(indexedTitles, id),
              (last) => drawn === text || last === title,
            ),
        ) ||
        // An answer about a draft edits the PRD, which can make a section need writing again.
        (!options.yes &&
          options.dryRun !== true &&
          draftCountOf(prd, Option.map(part, idsOfPart), documents.prd) > 0) ||
        (!options.spec && Array.isReadonlyArrayNonEmpty(replan.untasked))
      );
    },
  });
});

/**
 * `--accept`: records the current hashes of the PRD sections a spec section implements, and of the
 * spec sections it depends on, in its `writtenFrom` in `spec.json`, so the section is no longer out
 * of date. Nothing else changes: not the body hash, which stays what prddd wrote or null for a
 * person's section, and not another section.
 */
export const accept = Effect.fn("plan.accept")(function* (section: string) {
  const refuse = (reason: string) => new AcceptRefused({ reason, section });
  const prdText = yield* loadPrd;
  const prd = assignSectionIds(prdText, "prd").markdown;
  const spec = yield* loadSpec;
  const manifest = yield* optionally(loadManifest);
  const previous = yield* Effect.flatMap(loadSpecIndex, (index) =>
    Effect.fromOption(index).pipe(Effect.mapError(() => refuse("spec.json does not exist"))),
  );
  const entry = yield* Array.findFirst(previous.sections, (found) => found.id === section).pipe(
    Effect.fromOption,
    Effect.mapError(() => refuse("spec.json has no such section")),
  );
  const current = yield* Array.findFirst(
    derivedOf({
      manifest: { tasks: tasksOf(manifest) },
      prd,
      previous: Option.some(previous),
      spec,
      written: [entry.id],
    }),
    (found) => found.id === entry.id,
  ).pipe(
    Effect.fromOption,
    Effect.mapError(() => refuse("spec.md has no such section")),
  );
  const accepted: SpecIndex = {
    ...previous,
    sections: Array.map(previous.sections, (found) =>
      found.id === entry.id
        ? { ...found, writtenFrom: { ...current.writtenFrom, body: found.writtenFrom.body } }
        : found,
    ),
  };
  const text = yield* specIndexText(accepted);
  yield* writeCairn("spec.json", text);
  yield* Console.log(`Accepted ${section}`);
});

/** Writes `prd.md`. */
const savePrd = (text: string) => writeCairn("prd.md", text);

/**
 * Settles the PRD's done-when statements before the spec is written (`spec.planning.done-when.asking-the-person`):
 * drafts them for the parts that have none, writes them into `prd.md`, then asks about each draft.
 * A first plan drafts for every section and item; planning again, only for the sections nothing
 * covers. Returns the PRD as it is after the answers.
 */
const statementsStep = Effect.fn("plan.statementsStep")(function* (
  documents: PlanDocuments,
  config: PrdddConfig,
  options: PlanOptions,
  prd: string,
  manifest: Option.Option<Manifest>,
  part: Option.Option<Part>,
  planned: ReadonlyArray<PrdSectionId>,
) {
  const spec = yield* optionally(loadSpec);
  // A first plan drafts for every section and item, and planning again for the sections nothing
  // covers. A part run does the same inside the part, and asks about the part's drafts only.
  const only: Option.Option<ReadonlyArray<string>> = yield* Option.match(spec, {
    onNone: () => Effect.succeed(Option.map(part, ({ ids }) => Array.fromIterable<string>(ids))),
    onSome: (text) =>
      options.respec
        ? Effect.succeedNone
        : Effect.map(indexFor(part, prd, manifest), (index) =>
            Option.some<ReadonlyArray<string>>(
              // The items mapping sends to planning are targets like the uncovered sections.
              Array.dedupe(
                Array.appendAll(
                  replanFor({ documents, part, prd }, text, index, manifest).scoped.uncovered,
                  planned,
                ),
              ),
            ),
          ),
  });
  const targets = yield* partsToDraft(prd, targetsOf(prd, only, documents.prd), config.judge);
  const drafted = yield* draftStatements(prd, targets, savePrd);
  const owners = Option.map(part, idsOfPart);
  const judged = yield* judgeDrafts(drafted, options, savePrd, owners, config.judge).pipe(
    RunLog.step("judge"),
  );
  // A dry run asks nothing; any other run stops at the statements decision.
  if (options.dryRun !== true) {
    const drafts = Array.map(pendingOf(judged.prd, owners), (draft) => ({
      id: draft.id,
      section: draft.title,
      text: draft.words,
    }));
    if (Array.isReadonlyArrayNonEmpty(drafts)) {
      const terminal = yield* Effect.serviceOption(TerminalTaskReview);
      if (Option.isSome(terminal)) {
        yield* askStatements(judged.prd, options, savePrd, owners, judged.notes);
        yield* Ref.set(terminal.value, "statements");
      }
      return yield* new PlanningCheckpoint({
        state: pending({ checkpoint: "statements", drafts }),
      });
    }
    return judged.prd;
  }
  return yield* askStatements(judged.prd, options, savePrd, owners, judged.notes);
});

/**
 * Runs a fresh spec's checkpoint so an interrupt does not lose it (`spec.planning.cairn-plan`).
 * The checkpoint records which sections prddd generated, and without it the next run takes them
 * for a person's. An interrupted run waits for it for `INDEX_GRACE`, then cancels it, and says the
 * index was not saved unless `indexed` says it was: a provider that never answers cannot keep the
 * process alive. Only that wait is uninterruptible, so a failing index call still cancels its
 * siblings.
 */
const durable = <E, R>(checkpoint: Effect.Effect<void, E, R>, indexed: Effect.Effect<boolean>) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Effect.forkChild(checkpoint), (running) =>
      restore(Fiber.join(running)).pipe(
        // A checkpoint that failed has interrupted siblings in its cause, and is not an interrupt.
        Effect.onError((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Fiber.await(running).pipe(
                Effect.timeoutOption(INDEX_GRACE),
                Effect.andThen(indexed),
                // The line is printed first: cancelling a CLI planner waits for its process.
                Effect.flatMap((saved) => (saved ? Effect.void : Console.error(INDEX_NOT_SAVED))),
                Effect.andThen(Fiber.interrupt(running)),
              )
            : Effect.void,
        ),
      ),
    ),
  );

/** The spec and the tasks: what `steps` does once the PRD's statements are settled. */
const planSteps = Effect.fn("plan.planSteps")(function* (
  inputs: Inputs,
  manifest: Option.Option<Manifest>,
  items: ItemsMapped,
) {
  const { options } = inputs;
  const step = yield* specStep(inputs, manifest, items).pipe(RunLog.step("spec"));
  const { sections, wrote: specWritten } = step;
  const kept = options.respec ? Option.none<Manifest>() : manifest;
  // A fresh spec's index is saved before its review. A dry run writes to memory, so its index would
  // be lost either way and an interrupt cancels it.
  if ("fresh" in step)
    yield* options.dryRun === true
      ? step.fresh.checkpoint
      : durable(step.fresh.checkpoint, step.fresh.indexed);
  const ids = options.spec ? Option.none() : yield* draftable(inputs, manifest);
  if (Option.isNone(ids)) {
    if (!specWritten && !(yield* redraw(inputs.prd, manifest))) {
      yield* Console.log(Option.isSome(inputs.part) ? PART_UP_TO_DATE : UP_TO_DATE);
    }
    const everything = yield* Ref.get(inputs.judged);
    return { ...nothingPlanned, flags: flagsOf(everything), sections, sectionIds: step.sectionIds };
  }
  // A run that wrote no spec drafts its tasks without asking (step 2 of `spec.planning.cairn-plan`),
  // and a dry run asks nothing.
  if (specWritten && options.dryRun !== true) {
    const markdown = yield* loadSpec;
    // The review lists what the tasks will be drafted for: the whole of a fresh spec, and otherwise
    // the sections planning again wrote or found without a task.
    const reviewedSections = Array.filterMap(sectionsOf(markdown), (section) =>
      Option.match(
        Option.filter(Schema.decodeUnknownOption(SpecSectionId)(section.id), (id) =>
          Array.contains(ids.value, id),
        ),
        {
          onSome: (id) =>
            Result.succeed({ id, line: section.line, implements: section.keys.implements }),
          onNone: () => Result.failVoid,
        },
      ),
    );
    const judgments = yield* Ref.get(inputs.judged);
    return yield* new PlanningCheckpoint({
      state: pending(
        { checkpoint: "spec", sections: reviewedSections },
        { sections: ids.value, judgments },
      ),
    });
  }
  const proposal = yield* proposeTasks(inputs, kept, ids.value);
  const planned = yield* tasksStep(inputs, kept, proposal).pipe(
    Effect.onExit(() => recordTasksStep(proposal.startedAt)),
  );
  return { ...planned, sections, sectionIds: step.sectionIds };
});

/**
 * Runs the steps of `prd plan` (`spec.planning.cairn-plan`): the done-when statements, the spec,
 * then the tasks, each followed by a question. On a plan that has a spec or tasks already it plans again
 * (`spec.planning.again`): spec sections for PRD sections nothing covers, tasks for spec sections
 * nothing builds, and a report of what went stale; no task in the manifest changes. The judging
 * checkpoints (`spec.judging.checkpoints`) run inside the spec and tasks steps.
 */
const steps = Effect.fn("plan.steps")(function* (options: PlanOptions, documents: PlanDocuments) {
  if (Predicate.isNotUndefined(options.accept)) {
    yield* accept(options.accept);
    return nothingPlanned;
  }
  const manifest = yield* optionally(loadManifest);
  yield* refuseRestart(options, manifest);

  const config = yield* configOf(options.planner);
  const told = yield* Ref.make(false);
  // The IDs of a part run are checked here, before anything is written, even the IDs the PRD lacks.
  const prdText = yield* loadPrd;
  const assigned = yield* identified(options, prdText, documents);
  const { part } = assigned;
  if (Array.isReadonlyArrayNonEmpty(assigned.added)) {
    yield* writeCairn("prd.md", assigned.markdown);
    yield* Effect.forEach(assigned.added, (id) => Console.log(`Added ${id}`), { discard: true });
  }
  const judged = yield* Ref.make<ReadonlyArray<Judgment>>([]);
  // Mapping runs before the statements: an item it sends to planning has its statements drafted.
  const items = yield* mapStep(
    { config, documents, judged, options, part, prd: assigned.markdown, told },
    manifest,
  ).pipe(RunLog.step("map"));
  const prd = yield* statementsStep(
    documents,
    config,
    options,
    assigned.markdown,
    manifest,
    part,
    items.planned,
  ).pipe(
    Effect.catchTag("PlanningCheckpoint", (request) =>
      Effect.gen(function* () {
        const judgments = yield* Ref.get(judged);
        return yield* new PlanningCheckpoint({
          state: { ...request.state, items: items.planned, mapped: items.mapped, judgments },
        });
      }),
    ),
    Effect.catchTag("PlanningCheckpoint", toldIn(told)),
    RunLog.step("statements"),
  );
  const planned = yield* planSteps(
    { config, documents, judged, options, part, prd, told },
    manifest,
    items,
  ).pipe(Effect.catchTag("PlanningCheckpoint", toldIn(told)));
  const drafts = draftCountOf(prd, Option.map(part, idsOfPart), documents.prd);
  // A run that ends with a decision's result gets its warnings there; a dry run makes no decision.
  if (drafts > 0 && options.dryRun === true) {
    yield* Console.log(draftWarning(drafts, Option.isSome(part)));
  }
  return {
    ...planned,
    part: Option.match(part, { onNone: () => [], onSome: ({ named }) => named }),
  };
});

export const planDraftWarnings = Effect.fn("plan.draftWarnings")(function* (options: PlanOptions) {
  const prd = yield* loadPrd;
  const documents = planDocuments();
  const { part } = yield* identified(options, prd, documents);
  const count = draftCountOf(prd, Option.map(part, idsOfPart), documents.prd);
  return count === 0 ? [] : [draftWarning(count, Option.isSome(part))];
});

/** The checkpoint again, recording whether the run said judging was skipped. */
const toldIn = (told: Ref.Ref<boolean>) => (request: PlanningCheckpoint) =>
  Effect.flatMap(Ref.get(told), (said) =>
    Effect.fail(new PlanningCheckpoint({ state: Struct.assign(request.state, { told: said }) })),
  );

/**
 * Continue from a durable checkpoint using the reviewed files and prior judgments. `edited` says a
 * person edited `spec.md` at the spec review, so its index is built again before the tasks are
 * drafted (step 6 of `spec.planning.cairn-plan`).
 */
export const resumeCheckpoint = Effect.fn("plan.resumeCheckpoint")(function* (
  options: PlanOptions,
  state: PendingPlan,
  answer: ContinueInput,
  edited: boolean = false,
) {
  if (state.review.checkpoint === "tasks") {
    yield* Effect.forEach(
      state.writes,
      ({ file, text }) =>
        writeCairn(file, text).pipe(
          Effect.andThen(
            file === "manifest.json"
              ? Console.log(`Wrote ${CAIRN_DIRECTORY}/manifest.json`)
              : file === "spec.md"
                ? Console.log(`Drew the stack diagram in ${CAIRN_DIRECTORY}/spec.md`)
                : Effect.void,
          ),
        ),
      { discard: true },
    );
    return;
  }
  const documents = planDocuments();
  const config = yield* configOf(options.planner);
  const original = yield* loadPrd;
  const assigned = yield* identified(options, original, documents);
  const manifest = yield* optionally(loadManifest);
  const judged = yield* Ref.make(state.judgments);
  const told = yield* Ref.make(state.told);
  const prd =
    state.review.checkpoint === "statements"
      ? Array.reduce(state.review.drafts, original, (text, draft) => {
          const response = answer.answers[draft.id];
          if (response === undefined || response === "skip") return text;
          return settle(
            text,
            draft.id,
            Predicate.isString(response)
              ? { _tag: response }
              : { _tag: "rewrite", text: response.rewrite },
          );
        })
      : original;
  if (prd !== original) yield* savePrd(prd);
  const inputs = { options, documents, config, part: assigned.part, prd, judged, told };
  if (state.review.checkpoint === "statements") {
    yield* planSteps(inputs, manifest, { mapped: state.mapped, planned: state.items }).pipe(
      Effect.catchTag("PlanningCheckpoint", toldIn(told)),
    );
    return;
  }
  const kept = options.respec ? Option.none<Manifest>() : manifest;
  if (edited) {
    // The sections a person edited keep the record of which were generated.
    const spec = yield* loadSpec;
    const previous = yield* loadSpecIndex;
    yield* writeIndex(
      prd,
      kept,
      {
        previous,
        written: [],
        changed: Option.match(previous, {
          onNone: () => [],
          onSome: (index) => editedOf(spec, index),
        }),
      },
      Option.some(spec),
    );
  }
  // The tasks are drafted from spec.md as it is now, which a person may have edited at the review.
  // An edit that left nothing to draft ends the run as an up-to-date plan does.
  const toDraft = yield* draftable(inputs, manifest);
  if (Option.isNone(toDraft)) {
    if (!(yield* redraw(prd, manifest)))
      yield* Console.log(Option.isSome(assigned.part) ? PART_UP_TO_DATE : UP_TO_DATE);
    return;
  }
  const proposed = yield* proposeTasks(inputs, kept, toDraft.value);
  yield* tasksStep(inputs, kept, proposed).pipe(
    Effect.ensuring(recordTasksStep(proposed.startedAt)),
    Effect.catchTag("PlanningCheckpoint", toldIn(told)),
  );
});

/** A dry run: both steps over an in-memory copy of `.cairn/`, then one line of totals. */
export const dryRunReport = Effect.fn("plan.dryRun")(function* (
  options: PlanOptions,
  documents: PlanDocuments,
) {
  const [elapsed, planned] = yield* Effect.timed(steps(options, documents));
  if (Predicate.isNotUndefined(options.accept)) {
    return undefined;
  }
  const { planner } = yield* configOf(options.planner);
  const totals = totalsLine({
    ...planned,
    agent: planner.source === "api" ? planner.provider : planner.cli,
    model: Option.getOrElse(Option.fromUndefinedOr(planner.model), () => "default"),
    seconds: Number.round(Duration.toSeconds(elapsed), 1),
    source: planner.source,
  });
  yield* Console.log(totals);
  return {
    kind: "dry-run" as const,
    totals,
    sections: planned.sectionIds ?? [],
    tasks: planned.taskIds ?? [],
  };
});

export const simulatePlan = (options: PlanOptions, documents = planDocuments()) =>
  dryRunReport(options, documents).pipe(
    Effect.provide(inMemory),
    Effect.provideService(simulated, true),
  );
/** Prints the run's breakdown to stderr, and the folder it was written to. A run with no log prints nothing. */
const printBreakdown = (log: Option.Option<{ readonly directory: string }>) =>
  Effect.flatMap(RunLog.entries, (entries) =>
    Array.isReadonlyArrayNonEmpty(entries)
      ? Effect.forEach(
          Array.appendAll(
            breakdownLines(breakdownOf(entries)),
            Option.match(
              Option.filter(log, ({ directory }) => String.isNonEmpty(directory)),
              {
                onNone: () => [],
                onSome: ({ directory }) => [`Run folder: ${directory}`],
              },
            ),
          ),
          (line) => Console.error(line),
          { discard: true },
        )
      : Effect.void,
  );

/** What an error says: its message, or the `reason` of a tagged error that has no message. */
const messageOf = (error: unknown) =>
  Option.firstSomeOf([
    Option.liftPredicate(Predicate.isError(error) ? error.message : "", String.isNonEmpty),
    Option.filter(
      Option.fromUndefinedOr(Predicate.hasProperty(error, "reason") ? error.reason : undefined),
      (reason): reason is string => Predicate.isString(reason) && String.isNonEmpty(reason),
    ),
  ]);

/** How a run ended, and for a failure what its error says. */
const endOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.match(exit, {
    onFailure: (cause) =>
      Cause.hasInterruptsOnly(cause)
        ? { error: undefined, outcome: "interrupted" as const }
        : {
            error: Option.getOrElse(Option.map(messageOf(Cause.squash(cause)), Option.some), () =>
              Option.some(Cause.pretty(cause)),
            ).pipe(Option.getOrUndefined),
            outcome: "failed" as const,
          },
    onSuccess: () => ({ error: undefined, outcome: "ok" as const }),
  });

/**
 * Runs `effect` as a recorded run: a `start` entry first, and an `end` entry whatever happens to
 * it, a failure and an interrupt included, so the run's file always ends (`spec.planning.telemetry.run-folder`).
 */
export const recorded = <A, E, R>(
  options: PlanOptions,
  config: PrdddConfig,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const at = yield* DateTime.now;
    const log = yield* Effect.serviceOption(RunLog);
    const stdio = yield* Effect.serviceOption(Stdio.Stdio);
    const argv = yield* Option.match(stdio, {
      onNone: () => Effect.succeed(Array.empty<string>()),
      onSome: (found) => found.args,
    });
    const { planner } = config;
    yield* RunLog.record({
      argv,
      at,
      cli: planner.source === "cli" ? planner.cli : undefined,
      dryRun: options.dryRun === true,
      effort: Option.getOrUndefined(
        Option.liftPredicate(
          Record.fromEntries(
            Array.getSomes(
              Array.map(["spec", "sections", "tasks"], (call) =>
                Option.map(effortFor(config, call), (effort) => [call, effort] as const),
              ),
            ),
          ),
          Predicate.not(Record.isEmptyRecord),
        ),
      ),
      kind: "start",
      model: planner.model,
      part: Option.getOrElse(Option.fromUndefinedOr(options.part), () => []),
      provider: planner.source === "api" ? planner.provider : undefined,
      run: Option.match(log, { onNone: () => "", onSome: (found) => found.run }),
      small: planner.small,
      source: planner.source,
    });
    return yield* effect.pipe(
      Effect.onExit((exit) =>
        Effect.flatMap(DateTime.now, (ended) =>
          RunLog.record({
            at: ended,
            ...endOf(exit),
            kind: "end",
            seconds: Duration.toSeconds(DateTime.distance(at, ended)),
          }),
        ).pipe(Effect.andThen(printBreakdown(log))),
      ),
    );
  });

export const plan = Effect.fn("plan")(function* (
  options: PlanOptions,
  documents = planDocuments(),
) {
  if (options.dryRun === true) {
    yield* simulatePlan(options, documents);
  } else {
    yield* steps(options, documents);
  }
});

/** The planner of a run that calls none: any call fails, so a wrong `needsPlanner` shows. */
const unusedPlanner = Layer.succeed(
  Planner,
  Planner.of({
    spec: () =>
      Effect.fail(new PlannerError({ call: "spec", reason: "No planner call was expected." })),
    sections: () =>
      Effect.fail(new PlannerError({ call: "sections", reason: "No planner call was expected." })),
    tasks: () =>
      Effect.fail(new PlannerError({ call: "tasks", reason: "No planner call was expected." })),
    splitSection: () =>
      Effect.fail(
        new PlannerError({ call: "splitSection", reason: "No planner call was expected." }),
      ),
    splitTask: () =>
      Effect.fail(new PlannerError({ call: "splitTask", reason: "No planner call was expected." })),
    splitTrunk: Effect.fail(
      new PlannerError({ call: "splitTask", reason: "No planner call was expected." }),
    ),
    index: () =>
      Effect.fail(new PlannerError({ call: "index", reason: "No planner call was expected." })),
    statements: () =>
      Effect.fail(
        new PlannerError({ call: "statements", reason: "No planner call was expected." }),
      ),
  }),
);

const runFolder = Layer.unwrap(
  Effect.gen(function* () {
    const root = yield* (yield* MainCheckout).root;
    return RunLog.folder(root);
  }),
);

export const recordTerminalPlanning = <A, E, R>(
  options: PlanOptions,
  action: Effect.Effect<A, E, R>,
) =>
  Effect.flatMap(configOf(options.planner), (config) =>
    recorded(options, config, action).pipe(Effect.provide(runFolder)),
  );

export const checkPlanTargets = (options: PlanOptions) =>
  loadPrd.pipe(
    Effect.flatMap((prd) => identified(options, prd, planDocuments())),
    Effect.asVoid,
  );

/** Build a planning call from its stored per-run overrides, for CLI and MCP alike. */
export const withLivePlanning = <A, E, R>(
  options: PlanOptions,
  action: Effect.Effect<A, E, R>,
  modelNeeded?: boolean,
) =>
  Effect.gen(function* () {
    const config = yield* configOf(options.planner);
    // The model is built only for a run that calls it, so an up-to-date plan needs no CLI or key.
    const documents = planDocuments();
    // Git reads the PRD's history, to compare a changed PRD section with the body it had, the
    // base branch's history, which the conflict scores weigh files by, and the commits each task's
    // derived status comes from.
    const git = Layer.unwrap(
      Effect.gen(function* () {
        const root = yield* (yield* MainCheckout).root;
        return gitLayer(root);
      }),
    );
    const planner = Layer.unwrap(
      (modelNeeded === undefined
        ? needsPlanner(options, documents)
        : Effect.succeed(modelNeeded)
      ).pipe(
        Effect.map((needed) =>
          needed
            ? Planner.layerWith(config).pipe(Layer.provide(livePlannerModels(config)))
            : unusedPlanner,
        ),
      ),
    ).pipe(Layer.provide(git));
    // A Judge is provided only when a key or a gateway token is configured; without one the
    // checkpoints find none and are skipped.
    const live = action.pipe(
      Effect.provide(
        Layer.mergeAll(
          planner,
          Judge.whenConfigured(config),
          git,
          // A dry run writes nothing but its journal, so its judgments are not kept as examples.
          options.dryRun === true ? Layer.empty : ExampleStore.inOperation,
        ),
      ),
    );
    const activeLog = yield* Effect.serviceOption(RunLog);
    if (Option.isSome(activeLog)) return yield* live;
    return yield* recorded(options, config, live).pipe(Effect.provide(runFolder));
  });

import { runPlanCli } from "./plan-cli.ts";
export const planCommand = Command.make(
  "plan",
  {
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the next planning decision or result as JSON"),
      Flag.withDefault(false),
    ),
    decision: Flag.String("continue").pipe(
      Flag.withDescription("Continue a stored planning decision"),
      Flag.optional,
    ),
    answer: Flag.Literals("answer", ["yes", "no"]).pipe(
      Flag.withDescription("Answer a spec or task review"),
      Flag.optional,
    ),
    answers: Flag.String("answers").pipe(
      Flag.withDescription("Read statement answers from a JSON file"),
      Flag.optional,
    ),
    accept: Flag.String("accept").pipe(
      Flag.withDescription(
        "Accept a spec section as it is after its PRD sections changed, and plan nothing",
      ),
      Flag.optional,
    ),
    ids: Argument.String("id").pipe(
      Argument.withDescription(
        "A PRD heading or list item ID to plan with what is under it; none plans the whole PRD",
      ),
      Argument.variadic(),
    ),
    respec: Flag.Boolean("respec").pipe(
      Flag.withDescription(
        "Write the spec again and plan from nothing; refused once a task has left pending",
      ),
      Flag.withDefault(false),
    ),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription(
        "Plan in memory: ask nothing, write nothing, and print the totals of the run",
      ),
      Flag.withDefault(false),
    ),
    model: Flag.String("model").pipe(
      Flag.withDescription("Replace planner.model for this run"),
      Flag.optional,
    ),
    provider: Flag.Literals("provider", [
      "anthropic",
      "openai",
      "openrouter",
      "openai-compatible",
    ]).pipe(Flag.withDescription("Replace planner.provider for this run"), Flag.optional),
    source: Flag.Literals("source", ["cli", "api"]).pipe(
      Flag.withDescription("Replace planner.source for this run"),
      Flag.optional,
    ),
    spec: Flag.Boolean("spec").pipe(
      Flag.withDescription("Stop after the spec, without asking"),
      Flag.withDefault(false),
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withDescription("Answer yes to both questions"),
      Flag.withDefault(false),
    ),
  },
  ({
    accept: accepted,
    ids,
    model,
    provider,
    source,
    json,
    decision,
    answer,
    answers,
    ...flags
  }) => {
    const options: PlanOptions = {
      ...flags,
      accept: Option.getOrUndefined(accepted),
      part: ids,
      planner: {
        model: Option.getOrUndefined(model),
        provider: Option.getOrUndefined(provider),
        source: Option.getOrUndefined(source),
      },
    };
    return runPlanCli(options, {
      json,
      decision: Option.getOrUndefined(decision),
      answer: Option.getOrUndefined(answer),
      answers: Option.getOrUndefined(answers),
    });
  },
).pipe(Command.withDescription("Write spec.md and manifest.json from prd.md, asking after each"));
