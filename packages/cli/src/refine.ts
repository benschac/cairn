import { defaultConfig, JudgmentTarget, SpecSectionId, TaskId } from "@prddd/contract";
import type {
  Config,
  Judgment,
  Reasoning,
  Section,
  TaskDraft,
  ManifestTask,
  Sha256Hex,
} from "@prddd/contract";
import { historyCandidates, historyChoice, rankOf } from "@prddd/core/history";
import type { MetricTask } from "@prddd/core/metrics";
import type { DateTime } from "effect";
import { routingOf } from "@prddd/core/catalog";
import { StackJudgingInput, statementEvidence } from "@prddd/core/judging/questions";
import {
  activeJudge,
  ratedOf,
  taskRecommendation,
  routeOf,
  verdictOf,
} from "@prddd/core/judging/verdicts";
import { gateOf } from "@prddd/core/gates";
import { statementsOf, type TestedSection } from "@prddd/core/statements";
import { itemsOf } from "@prddd/core/items";
import { refinementMachine } from "@prddd/core/refinement-machine";
import { assignSectionIds, sectionIdsOf } from "@prddd/core/section-ids";
import { sectionsOf } from "@prddd/core/sections";
import type {
  SectionJudgingInput,
  SectionText,
  TaskJudgingInput,
} from "@prddd/core/judging/questions";
import type { Answer, Route, RoutedTask } from "@prddd/core/judging/verdicts";
import {
  Array,
  Effect,
  HashMap,
  HashSet,
  Number,
  Option,
  Record,
  Ref,
  Result,
  Schema,
  String,
  Struct,
  pipe,
} from "effect";
import { Chat } from "effect/ai";
import { initialTransition, transition } from "xstate";

import { branch } from "./chat.ts";
import { Judge } from "./judge.ts";
import type { AskedRequest, JudgeError } from "./judge.ts";
import { Planner } from "./planner.ts";
import type { PlannerError, SplitDependency } from "./planner.ts";

/** What `refine` reads (`spec.judging.checkpoints`). */
export interface RefineInput {
  readonly testedSections?: ReadonlyArray<TestedSection>;
  readonly prd: string;
  readonly spec: string;
  readonly drafts: ReadonlyArray<TaskDraft>;
  /**
   * The tasks the manifest already has, which a draft may depend on by ID. A split is told the
   * title and files of each one its draft depends on. Read only when a draft is split, so a run
   * that gives no drafts passes none.
   */
  readonly existing: ReadonlyArray<ManifestTask>;
  /** `Planner.spec` wrote the whole spec in this run, so every section is judged. */
  readonly specGenerated: boolean;
  /**
   * When planning again, the sections this run wrote or rewrote: the ones judged when
   * `specGenerated` is false. Ignored when it is true.
   */
  readonly written: ReadonlyArray<SpecSectionId>;
}

/**
 * What `refine` returns: the spec and drafts after the checkpoints, and every judgment it made.
 * A judgment with `action: "split"` or `"routed"` is behind a change; the rest only report.
 * Draft judgments name the draft by title, since a draft has no task ID yet.
 * `asked` holds the requests that gave them (`spec.judging.labels.example-store`), each named and
 * numbered by round as its judgments are, so `storeExamples` pairs them.
 */
export interface Refined {
  readonly asked: ReadonlyArray<AskedRequest>;
  readonly spec: string;
  readonly drafts: ReadonlyArray<TaskDraft>;
  readonly judgments: ReadonlyArray<Judgment>;
}

/** How many split requests are in flight at once, as many as `Judge` sends. */
const CONCURRENT_SPLITS = 4;

/**
 * `JudgingInputs` carries a stack even during refinement. Its question waits until
 * `stackOf` has ordered the real tasks.
 */
const PLACEHOLDER_STACK: StackJudgingInput = {
  feature: StackJudgingInput.fields.feature.make("refine"),
  goal: "",
  prdSections: [],
  tasks: [],
};

const isSpecSectionId = Schema.is(SpecSectionId);

/** The sections that have an ID, keyed by it as a plain string, so a PRD or spec ID finds it. */
const byId = (sections: ReadonlyArray<Section>): HashMap.HashMap<string, Section> =>
  HashMap.fromIterable(
    Array.getSomes(
      Array.map(sections, (section) =>
        Option.map(Option.fromUndefinedOr(section.id), (id) => [id, section] as const),
      ),
    ),
  );

/** The text of each ID's section, in the order given; an ID no section has is left out. */
const textsOf = (
  sections: HashMap.HashMap<string, Section>,
  ids: ReadonlyArray<string>,
): ReadonlyArray<SectionText> =>
  Array.getSomes(
    Array.map(ids, (id) =>
      Option.map(HashMap.get(sections, id), ({ body, title }) => ({ body, title })),
    ),
  );

/** A spec section as `inputsOf` gives it, so the hash matches what `prd judge` computes. */
const sectionInputOf =
  (prd: HashMap.HashMap<string, Section>) =>
  (section: Section): SectionJudgingInput => ({
    body: section.body,
    files: section.keys.files,
    implements: textsOf(prd, section.keys.implements),
    title: section.title,
  });

/**
 * A draft as a task input. Its `dependsOn` already holds titles, or IDs of planned tasks. It has
 * no `others`: until `stackOf` orders the drafts nothing says what a draft does not depend on, so
 * `ordered` waits for `prd plan`'s fourth checkpoint.
 */
const draftInputOf = (
  prd: HashMap.HashMap<string, Section>,
  spec: HashMap.HashMap<string, Section>,
  draft: TaskDraft,
): TaskJudgingInput => ({
  dependsOn: draft.dependsOn,
  files: draft.files,
  others: [],
  prdSections: textsOf(prd, draft.prdSections),
  specSections: textsOf(spec, draft.specSections),
  title: draft.title,
});

/** The `size` judgment among `judgments` when it is `too_large` with probability enough to act. */
const confidentlyTooLarge = (
  judgments: ReadonlyArray<Judgment>,
  minProbability: number,
): Option.Option<Judgment> =>
  Array.findFirst(
    judgments,
    (judgment) =>
      judgment.question === "size" &&
      Option.exists(
        ratedOf(judgment.answer),
        (rated) =>
          rated.label === "too_large" &&
          Option.exists(
            Record.get(rated.probabilities, rated.label),
            Number.isGreaterThanOrEqualTo(minProbability),
          ),
      ),
  );

/** `judgments` with the `size` one given `action` and `note` after its message. */
const notedSize = (
  judgments: ReadonlyArray<Judgment>,
  action: "none" | "split",
  note: string,
): ReadonlyArray<Judgment> =>
  Array.map(judgments, (judgment) =>
    judgment.question === "size"
      ? Struct.evolve(judgment, {
          action: (): Judgment["action"] => action,
          message: (message) => `${message}; ${note}`,
        })
      : judgment,
  );

const quoted = (items: ReadonlyArray<string>) =>
  Array.join(
    Array.map(items, (item) => `"${item}"`),
    ", ",
  );

/** The lines without the blank ones at the end. */
const withoutTrailingBlanks = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.reverse(Array.dropWhile(Array.reverse(lines), (line) => String.isEmpty(String.trim(line))));

/** A heading line without its `{#id}`. */
const withoutId = String.replace(/[ \t]*\{#[^}\s]+\}[ \t]*$/u, "");

/** Where a section's own text sits in the spec's lines: from its heading to the next heading. */
interface Span {
  readonly end: number;
  readonly section: Section;
  readonly start: number;
}

const spanOf = (spec: string, id: string): Option.Option<Span> => {
  const sections = sectionsOf(spec);
  return pipe(
    Array.findFirstIndex(sections, (section) => section.id === id),
    Option.flatMap((index) =>
      Option.map(Array.get(sections, index), (section) => ({
        end: Option.getOrElse(
          Option.map(Array.get(sections, index + 1), (next) => next.line - 1),
          () => Array.length(String.split(spec, "\n")),
        ),
        section,
        start: section.line - 1,
      })),
    ),
  );
};

/** A section's own markdown, heading included, as `Planner.splitSection` reads it. */
const markdownOf = (spec: string, { end, start }: Span) =>
  Array.join(
    withoutTrailingBlanks(Array.take(Array.drop(String.split(spec, "\n"), start), end - start)),
    "\n",
  );

/**
 * The markdown of the sections some IDs name, in the order given, as `Planner.splitTask` reads
 * them: all of the spec a split is sent. An ID the spec does not have adds nothing, and one named
 * twice is sent once. `sections` is `spec` as `sectionsOf` parsed it: each section is its heading
 * line and the body already parsed, so a round's splits never parse the spec again.
 * `taskContextOf` cuts what `Planner.tasks` is sent with it too, from the spec and from the PRD.
 */
export const sectionsMarkdownOf = (spec: string, sections: ReadonlyArray<Section>) => {
  const lines = String.split(spec, "\n");
  const own: Record.ReadonlyRecord<string, string> = Record.fromEntries(
    Array.getSomes(
      Array.map(sections, (section) =>
        Option.map(
          Option.all([Option.fromUndefinedOr(section.id), Array.get(lines, section.line - 1)]),
          ([id, heading]) => [id, String.trimEnd(`${heading}\n${section.body}`)] as const,
        ),
      ),
    ),
  );
  return (ids: ReadonlyArray<string>) =>
    Array.join(Array.getSomes(Array.map(Array.dedupe(ids), (id) => Record.get(own, id))), "\n\n");
};

/**
 * The spec with section `id` replaced by `reply`, the sections `Planner.splitSection` wrote, and
 * the IDs of those sections; or why the split is discarded. A reply heading whose ID the spec
 * already has loses it, and every heading without one gets one from `assignSectionIds`. The
 * split is discarded when the reply has no section, or a section in it drops one of the
 * original's `Implements`, inherited ones included.
 */
const splicedSection = (
  spec: string,
  id: SpecSectionId,
  reply: string,
): Result.Result<{ readonly added: ReadonlyArray<SpecSectionId>; readonly spec: string }, string> =>
  Option.match(spanOf(spec, id), {
    onNone: () => Result.fail(`${id} is no longer in the spec`),
    onSome: ({ end, section: original, start }) => {
      const lines = String.split(spec, "\n");
      const taken = HashSet.fromIterable(sectionIdsOf(spec));
      const clashing = HashSet.fromIterable(
        Array.getSomes(
          Array.map(sectionsOf(reply), (heading) =>
            pipe(
              Option.fromUndefinedOr(heading.id),
              Option.filter((headingId) => HashSet.has(taken, headingId)),
              Option.map(() => heading.line - 1),
            ),
          ),
        ),
      );
      const replyLines = withoutTrailingBlanks(
        Array.map(String.split(reply, "\n"), (line, index) =>
          HashSet.has(clashing, index) ? withoutId(line) : line,
        ),
      );
      const before = Array.take(lines, start);
      const after = Array.drop(lines, end);
      const gap = Array.isReadonlyArrayNonEmpty(after) ? [""] : [];
      // IDs are assigned with the whole spec around the reply, so they nest under its parent and
      // stay unique; only the reply's lines take them, so no other heading changes.
      const named = Array.take(
        Array.drop(
          String.split(
            assignSectionIds(
              Array.join(Array.flatten([before, replyLines, gap, after]), "\n"),
              "spec",
            ).markdown,
            "\n",
          ),
          start,
        ),
        Array.length(replyLines),
      );
      const markdown = Array.join(Array.flatten([before, named, gap, after]), "\n");
      // `assignSectionIds` keeps the line count, so the reply's sections are the ones in its lines.
      const replacements = Array.filter(
        sectionsOf(markdown),
        (heading) => heading.line > start && heading.line <= start + Array.length(replyLines),
      );
      const dropped = Array.filterMap(replacements, (replacement) =>
        pipe(
          Array.filter(
            original.keys.implements,
            (prdId) => !Array.contains(replacement.keys.implements, prdId),
          ),
          Array.match({
            onEmpty: () => Result.failVoid,
            onNonEmpty: (missing) =>
              Result.succeed(
                `${Option.getOrElse(Option.fromUndefinedOr(replacement.id), () => replacement.title)} drops Implements ${Array.join(missing, ", ")}`,
              ),
          }),
        ),
      );
      return Array.isReadonlyArrayEmpty(replacements)
        ? Result.fail("the reply has no sections")
        : Array.isReadonlyArrayNonEmpty(dropped)
          ? Result.fail(Array.join(dropped, "; "))
          : Result.succeed({
              added: Array.getSomes(
                Array.map(replacements, (replacement) =>
                  Option.filter(Option.fromUndefinedOr(replacement.id), isSpecSectionId),
                ),
              ),
              spec: markdown,
            });
    },
  });

/**
 * The tasks a draft's `dependsOn` names, as `Planner.splitTask` lists them: another draft by its
 * title, or a task the manifest already has by its ID, each with its files. A name neither has is
 * listed with no files, and a name given twice is listed once.
 */
const inheritedOf = (drafts: ReadonlyArray<TaskDraft>, existing: ReadonlyArray<ManifestTask>) => {
  const known = HashMap.fromIterable<string, Pick<SplitDependency, "files" | "title">>(
    Array.appendAll(
      Array.map(
        existing,
        ({ files, id, title }) => [id, { files, title: Option.some(title) }] as const,
      ),
      Array.map(drafts, ({ files, title }) => [title, { files, title: Option.none() }] as const),
    ),
  );
  return (dependsOn: ReadonlyArray<string>): ReadonlyArray<SplitDependency> =>
    Array.map(Array.dedupe(dependsOn), (name) =>
      Option.match(HashMap.get(known, name), {
        onNone: () => ({ files: [], name, title: Option.none() }),
        onSome: ({ files, title }) => ({ files, name, title }),
      }),
    );
};

/** One clause of why a split is discarded, `verb` and what it is said of, or none for nothing. */
const clauseOf = (verb: string, items: ReadonlyArray<string>) =>
  Array.match(items, {
    onEmpty: () => [],
    onNonEmpty: (some) => [`${verb} ${Array.join(some, ", ")}`],
  });

/**
 * Why a split of `draft` into `replacements` is discarded: a spec section, a file or a dependency
 * of the draft that none of them keeps, or a file the draft does not have. None when they cover
 * it and add no file. A dependency is a name in the draft's `dependsOn`, a task outside the split
 * that still has to land first, so one replacement at least has to keep it.
 */
const discardedFor = (
  draft: TaskDraft,
  replacements: ReadonlyArray<TaskDraft>,
): Option.Option<string> => {
  const missing = (field: (draft: TaskDraft) => ReadonlyArray<string>) =>
    Array.filter(
      field(draft),
      (item) =>
        !Array.some(replacements, (replacement) => Array.contains(field(replacement), item)),
    );
  const reasons = Array.appendAll(
    clauseOf(
      "drops",
      Array.flatten([
        Array.map(missing(Struct.get("specSections")), (id) => `spec section ${id}`),
        Array.map(missing(Struct.get("files")), (path) => `file ${path}`),
        Array.map(missing(Struct.get("dependsOn")), (name) => `dependency ${name}`),
      ]),
    ),
    clauseOf(
      "adds",
      Array.map(
        Array.difference(
          Array.dedupe(Array.flatMap(replacements, Struct.get("files"))),
          draft.files,
        ),
        (path) => `file ${path}`,
      ),
    ),
  );
  return Array.match(reasons, {
    onEmpty: () => Option.none(),
    onNonEmpty: (some) => Option.some(`it ${Array.join(some, " and ")}`),
  });
};

/**
 * `draft` with each dependency on a draft split this round replaced by that draft's
 * replacements. `origin` is the draft it replaces, if it is a replacement: it drops a dependency
 * on that one, which would make the replacements depend on each other.
 */
const rewired = (
  draft: TaskDraft,
  splits: HashMap.HashMap<string, ReadonlyArray<string>>,
  origin: Option.Option<string>,
): TaskDraft =>
  Struct.evolve(draft, {
    dependsOn: (dependsOn) =>
      Array.dedupe(
        Array.flatMap(dependsOn, (title) =>
          Option.contains(origin, title)
            ? []
            : Option.match(HashMap.get(splits, title), {
                onNone: () => [title],
                onSome: (titles) => Array.filter(titles, (own) => own !== draft.title),
              }),
        ),
      ),
  });

/**
 * `specSections` with each section a split replaced named by its replacements, in the order the
 * splits happened, so a replacement split again is followed to its own replacements.
 */
const renamed = (
  specSections: TaskDraft["specSections"],
  renames: ReadonlyArray<readonly [string, Array.NonEmptyReadonlyArray<SpecSectionId>]>,
): TaskDraft["specSections"] =>
  Array.reduce(renames, specSections, (ids, [from, to]) =>
    Array.dedupe(Array.flatMap(ids, (id) => (id === from ? to : Array.make(id)))),
  );

/** A routing judgment with the verdict and message `routeOf` gave, `routed` when it changed. */
const routedJudgment = (judgment: Judgment, route: Route<string>, before: string): Judgment => {
  const after = Option.getOrElse(route.value, () => before);
  const changed = after !== before;
  return Struct.evolve(judgment, {
    action: (): Judgment["action"] => (changed ? "routed" : "none"),
    message: () => (changed ? `${route.message}; routed ${before} to ${after}` : route.message),
    verdict: () => route.verdict,
  });
};

/**
 * A draft's judgment as its round reports it. A `category` answer is compared with the draft's
 * category, so the verdict is right even for a draft a split later replaces.
 */
const comparedWith = (judgment: Judgment, task: RoutedTask, config: Pick<Config, "judge">) => {
  if (judgment.question !== "category") {
    return judgment;
  }
  const { message, verdict } = verdictOf(
    judgment.question,
    judgment.answer,
    activeJudge(config.judge),
    task,
  );
  return Struct.evolve(judgment, { message: () => message, verdict: () => verdict });
};

/** What a `model` question the judge did not ask, because there is one model, answers. */
const NOT_ASKED: Answer = {
  description: "judge.models names fewer than two models, so the judge was not asked",
  unanswered: "Missing",
};

/** One draft with the judgments of the round it was last judged in. */
interface Judged {
  readonly draft: TaskDraft;
  readonly judgments: ReadonlyArray<Judgment>;
}

/**
 * The routing checkpoint for one draft: its `model` and `reasoning` answers go through `routeOf`.
 * A confident answer replaces the planner's value; otherwise the planner's value stays. Its
 * `category` answer is compared with the draft's category for its verdict and message, and the
 * draft's category stays whatever the answer is.
 */
const routed = (
  { draft, judgments }: Judged,
  config: Pick<Config, "categories" | "judge"> & Partial<Pick<Config, "routing" | "humanPaths">>,
): Judged => {
  const answerTo = (question: "model" | "reasoning") =>
    Option.getOrElse(
      Option.map(
        Array.findFirst(judgments, (judgment) => judgment.question === question),
        Struct.get("answer"),
      ),
      () => NOT_ASKED,
    );
  const recorded = Option.getOrUndefined(
    Array.findFirst(judgments, (j) => j.question === "model").pipe(
      Option.orElse(() => Array.findFirst(judgments, (j) => j.question === "reasoning")),
    ),
  );
  const routing = activeJudge(config.judge).automaticRouting
    ? config.routing
    : routingOf({ ...defaultConfig, ...config, routing: config.routing ?? defaultConfig.routing });
  if (
    routing !== undefined &&
    Array.isReadonlyArrayNonEmpty(routing.catalog.models) &&
    recorded !== undefined
  ) {
    const catalogVersion = routing.catalog.version;
    const recommendation = taskRecommendation(
      draft,
      judgments,
      { judge: config.judge, routing },
      recorded.at,
    );
    const report = (j: Judgment): Judgment => {
      if (j.question !== "model" && j.question !== "reasoning") return j;
      if (recommendation === undefined)
        return Struct.assign(j, {
          verdict: "unsure" as const,
          message: "no eligible models; kept the planner's choice",
        });
      return Struct.assign(j, {
        recommendation,
        verdict: recommendation.applied ? ("pass" as const) : ("unsure" as const),
        action:
          j.question === recorded.question &&
          recommendation.applied &&
          (recommendation.model !== draft.model || recommendation.reasoning !== draft.reasoning)
            ? ("routed" as const)
            : ("none" as const),
        message: `${draft.model} ${draft.reasoning} → ${recommendation.model} ${recommendation.reasoning} (judge ${config.judge.provider} ${activeJudge(config.judge).model}; catalog ${catalogVersion}; ${recommendation.policy}; ${recommendation.applied ? "applied" : "advisory"})${recommendation.alternative === null ? "" : ` · alternative ${recommendation.alternative.model} ${recommendation.alternative.reasoning}`} ${Array.join(recommendation.uncertainties, ", ")}`,
      });
    };
    return {
      draft:
        recommendation?.applied === true
          ? Struct.assign(draft, {
              model: recommendation.model,
              reasoning: recommendation.reasoning,
            })
          : draft,
      judgments: Array.map(judgments, report),
    };
  }
  if (!activeJudge(config.judge).automaticRouting)
    return {
      draft,
      judgments: Array.map(judgments, (j) =>
        j.question === "model" || j.question === "reasoning"
          ? Struct.assign(j, {
              verdict: "unsure" as const,
              message: "automatic routing is advisory; kept the planner's choice",
            })
          : j,
      ),
    };
  const route = routeOf(
    { model: answerTo("model"), reasoning: answerTo("reasoning") },
    draft,
    activeJudge(config.judge),
  );
  return {
    draft: Struct.evolve(draft, {
      model: (model) => Option.getOrElse(route.model.value, () => model),
      reasoning: (reasoning): Reasoning => Option.getOrElse(route.reasoning.value, () => reasoning),
    }),
    judgments: Array.map(judgments, (judgment) =>
      judgment.question === "model"
        ? routedJudgment(judgment, route.model, draft.model)
        : judgment.question === "reasoning"
          ? routedJudgment(judgment, route.reasoning, draft.reasoning)
          : judgment,
    ),
  };
};

/** The judgments of one section. */
const ofSection = (judgments: ReadonlyArray<Judgment>, id: string) =>
  Array.filter(
    judgments,
    (judgment) => judgment.target.kind === "section" && judgment.target.id === id,
  );

/** The judgments of one draft, which a judgment names by title. */
const ofDraft = (judgments: ReadonlyArray<Judgment>, title: string) =>
  Array.filter(
    judgments,
    (judgment) => judgment.target.kind === "draft" && judgment.target.title === title,
  );

/**
 * The first three checkpoints (`spec.judging.checkpoints`) with whichever `Judge` and `Planner`
 * the environment provides. A round judges what is new and splits what is confidently
 * `too_large`; what a split writes is judged in the next round. Steps 1 and 2 each run at most
 * `judge.maxRounds` rounds, so nothing is split in the last one: what is still too large there
 * keeps its `flag`.
 *
 * 1. Sections: every section with a spec ID when `specGenerated`, otherwise those in `written`.
 *    A section marked `<!-- human -->` is judged and never split. `faithful`, `inScope` and
 *    `buildable` are reported and never acted on.
 * 2. Task size: every draft, then the drafts each split writes. `matches` and `inScope` are
 *    reported and never acted on. `ordered` is not asked here: it waits for the stack.
 * 3. Routing: every draft's `model` and `reasoning` answers, from the round it was judged in.
 *    Its `category` answer is reported against the draft's category and never changes it.
 */
export const refineWith = Effect.fn("refineWith")(function* (
  input: RefineInput,
  config: Pick<Config, "categories" | "judge"> & Partial<Pick<Config, "routing" | "humanPaths">>,
) {
  const judge = yield* Judge;
  const planner = yield* Planner;
  const asked = yield* Ref.make<ReadonlyArray<AskedRequest>>([]);
  const { maxRounds } = config.judge;
  const { minProbability } = activeJudge(config.judge);
  const prdSections = sectionsOf(input.prd);
  const prdById = byId(prdSections);
  const items = itemsOf(input.prd, prdSections);
  const evidence = statementEvidence(
    statementsOf(input.prd, prdSections, items),
    input.testedSections ?? [],
  );

  /** Judges sections and drafts as round `round`. A draft's judgments name it by title. */
  const judged = Effect.fn("refine.judged")(function* (
    round: number,
    sections: ReadonlyArray<{ readonly id: SpecSectionId; readonly input: SectionJudgingInput }>,
    drafts: ReadonlyArray<{
      readonly input: TaskJudgingInput;
      readonly task: RoutedTask;
      readonly title: string;
    }>,
  ) {
    const ids = Array.map(drafts, (_, index) => TaskId.make(`draft-${index + 1}`));
    const titles = HashMap.fromIterable(
      Array.zipWith(ids, drafts, (id, { task, title }) => [id, { task, title }] as const),
    );
    const result = yield* judge.judge(
      {
        prdSections: [],
        sections,
        stack: PLACEHOLDER_STACK,
        tasks: Array.zipWith(ids, drafts, (id, draft) => ({ id, input: draft.input })),
      },
      { judgments: [], model: activeJudge(config.judge).model, version: 1 },
      { asks: (question) => question !== "ordered" && question !== "oneFeature" },
    );
    const inRound = (judgment: Judgment, target: JudgmentTarget) =>
      Struct.evolve(judgment, { round: () => round, target: () => target });
    yield* Ref.update(
      asked,
      Array.appendAll(
        Array.filterMap(result.asked, (request) =>
          JudgmentTarget.match(request.target, {
            draft: () => Result.failVoid,
            file: () => Result.failVoid,
            prd: () => Result.failVoid,
            section: () => Result.succeed(Struct.assign(request, { round })),
            stack: () => Result.failVoid,
            task: ({ id }) =>
              Option.match(HashMap.get(titles, id), {
                onNone: () => Result.failVoid,
                onSome: ({ title }) =>
                  Result.succeed(
                    Struct.assign(request, { round, target: { kind: "draft" as const, title } }),
                  ),
              }),
          }),
        ),
      ),
    );
    return Array.filterMap(result.judgments, (judgment) =>
      JudgmentTarget.match(judgment.target, {
        draft: () => Result.failVoid,
        file: () => Result.failVoid,
        prd: () => Result.failVoid,
        section: (target) => Result.succeed(inRound(judgment, target)),
        stack: () => Result.failVoid,
        task: ({ id }) =>
          Option.match(HashMap.get(titles, id), {
            onNone: () => Result.failVoid,
            onSome: ({ task, title }) =>
              Result.succeed(
                comparedWith(inRound(judgment, { kind: "draft", title }), task, config),
              ),
          }),
      }),
    );
  });

  const rounds = Effect.fn("refine.rounds")(function* <State>(
    initial: State,
    pending: ReadonlyArray<string>,
    judgeRound: (
      state: State,
      pending: ReadonlyArray<string>,
      round: number,
      phase: "splitting" | "reporting",
    ) => Effect.Effect<
      { readonly state: State; readonly added: ReadonlyArray<string> },
      JudgeError | PlannerError
    >,
  ) {
    const [ready] = initialTransition(refinementMachine, { maxRounds });
    let [round] = transition(refinementMachine, ready, { type: "targets", pending });
    let state = initial;
    // loop: splits supply the next round's targets until the machine finishes.
    while (round.value === "splitting" || round.value === "reporting") {
      const next = yield* judgeRound(
        state,
        round.context.pending,
        round.context.round,
        round.value,
      );
      state = next.state;
      [round] = transition(refinementMachine, round, { type: "targets", pending: next.added });
    }
    return state;
  });

  interface Sections {
    readonly judgments: ReadonlyArray<Judgment>;
    /** Each section a split replaced, with the IDs of its replacements, in the order of the splits. */
    readonly renames: ReadonlyArray<readonly [string, Array.NonEmptyReadonlyArray<SpecSectionId>]>;
    readonly spec: string;
  }

  /** Step 1 from round `round`, judging the sections `pending` names. */
  const sectionRound = (
    state: Sections,
    pending: ReadonlyArray<string>,
    round: number,
    phase: "splitting" | "reporting",
  ) =>
    Effect.gen(function* () {
      const wanted = HashSet.fromIterable(pending);
      const targets = Array.getSomes(
        Array.map(sectionsOf(state.spec), (section) =>
          pipe(
            Option.fromUndefinedOr(section.id),
            Option.filter(isSpecSectionId),
            Option.filter((id) => HashSet.has(wanted, id)),
            Option.map((id) => ({ id, section })),
          ),
        ),
      );
      if (Array.isReadonlyArrayEmpty(targets)) {
        return { state, added: [] };
      }
      const toInput = sectionInputOf(prdById);
      const judgments = yield* judged(
        round,
        Array.map(targets, ({ id, section }) => ({ id, input: toInput(section) })),
        [],
      );
      const outcomes = yield* Effect.forEach(
        targets,
        ({ id, section }) => {
          const own = ofSection(judgments, id);
          return Option.match(confidentlyTooLarge(own, minProbability), {
            onNone: () => Effect.succeed({ id, own, reply: Option.none<string>() }),
            onSome: (size) =>
              section.human
                ? Effect.succeed({
                    id,
                    own: notedSize(own, "none", "not split: a person wrote or edited it"),
                    reply: Option.none<string>(),
                  })
                : phase === "reporting"
                  ? Effect.succeed({
                      id,
                      own: notedSize(own, "none", `not split: round ${round} is judge.maxRounds`),
                      reply: Option.none<string>(),
                    })
                  : Effect.map(
                      planner.splitSection(
                        Option.match(spanOf(state.spec, id), {
                          onNone: () => section.body,
                          onSome: (span) => markdownOf(state.spec, span),
                        }),
                        size.message,
                      ),
                      (reply) => ({ id, own, reply: Option.some(reply) }),
                    ),
          });
        },
        { concurrency: CONCURRENT_SPLITS },
      );
      const next = Array.reduce(
        outcomes,
        {
          added: Array.empty<SpecSectionId>(),
          judgments: state.judgments,
          renames: state.renames,
          spec: state.spec,
        },
        (current, { id, own, reply }) =>
          Option.match(reply, {
            onNone: () => Struct.evolve(current, { judgments: (all) => Array.appendAll(all, own) }),
            onSome: (markdown) =>
              Result.match(splicedSection(current.spec, id, markdown), {
                onFailure: (why) =>
                  Struct.evolve(current, {
                    judgments: (all) =>
                      Array.appendAll(
                        all,
                        notedSize(own, "none", `the split was discarded: ${why}`),
                      ),
                  }),
                onSuccess: ({ added, spec }) => ({
                  added: Array.appendAll(current.added, added),
                  judgments: Array.appendAll(
                    current.judgments,
                    notedSize(own, "split", `split into ${Array.join(added, ", ")}`),
                  ),
                  renames: Array.match(added, {
                    onEmpty: () => current.renames,
                    onNonEmpty: (ids) => Array.append(current.renames, [id, ids] as const),
                  }),
                  spec,
                }),
              }),
          }),
      );
      return {
        state: { judgments: next.judgments, renames: next.renames, spec: next.spec },
        added: next.added,
      };
    });

  interface Drafts {
    /** Every draft, each with the judgments of the round it was judged in. */
    readonly current: ReadonlyArray<Judged>;
    /** The judgments of drafts a split replaced. */
    readonly replaced: ReadonlyArray<Judgment>;
  }

  /** Step 2 from round `round`, judging the drafts `pending` names by title. */
  const draftRound = (
    spec: string,
    state: Drafts,
    pending: ReadonlyArray<string>,
    round: number,
    phase: "splitting" | "reporting",
  ) =>
    Effect.gen(function* () {
      const fresh = Array.filter(state.current, ({ draft }) =>
        Array.contains(pending, draft.title),
      );
      if (Array.isReadonlyArrayEmpty(fresh)) {
        return { state, added: [] };
      }
      const specSections = sectionsOf(spec);
      const ownSectionsOf = sectionsMarkdownOf(spec, specSections);
      const inheritedBy = inheritedOf(
        Array.map(state.current, Struct.get("draft")),
        input.existing,
      );
      const specById = byId(specSections);
      const sections = Array.appendAll(prdSections, specSections);
      const withEvidence = (draft: TaskDraft): TaskJudgingInput => {
        const basic = draftInputOf(prdById, specById, draft);
        if (
          config.routing === undefined ||
          Array.isReadonlyArrayEmpty(config.routing.catalog.models)
        )
          return basic;
        return Struct.assign(basic, {
          gated: gateOf(draft, sections, { humanPaths: config.humanPaths ?? [] }, [], items)
            .required,
          statements: evidence(draft),
        });
      };
      const judgments = yield* judged(
        round,
        [],
        Array.map(fresh, ({ draft }) => ({
          input: withEvidence(draft),
          task: draft,
          title: draft.title,
        })),
      );
      // Every split of the round shares one opening, the rules of a split, in a trunk chat, and
      // asks in a branch of it, so the splits running at once never share a history and the trunk
      // keeps only the opening. A split is sent the sections its draft builds, not the spec, and
      // the title and files of each task its draft depends on.
      const outcomes = yield* Effect.forEach(
        fresh,
        ({ draft }) => {
          const own = ofDraft(judgments, draft.title);
          return Option.match(confidentlyTooLarge(own, minProbability), {
            onNone: () =>
              Effect.succeed({ draft, own, split: Option.none<ReadonlyArray<TaskDraft>>() }),
            onSome: (size) =>
              phase === "reporting"
                ? Effect.succeed({
                    draft,
                    own: notedSize(own, "none", `not split: round ${round} is judge.maxRounds`),
                    split: Option.none<ReadonlyArray<TaskDraft>>(),
                  })
                : Effect.map(
                    branch(
                      planner.splitTask(
                        draft,
                        size.message,
                        ownSectionsOf(draft.specSections),
                        inheritedBy(draft.dependsOn),
                      ),
                    ),
                    (replacements) => ({ draft, own, split: Option.some(replacements) }),
                  ),
          });
        },
        { concurrency: CONCURRENT_SPLITS },
      ).pipe(Effect.provideServiceEffect(Chat.Chat, planner.splitTrunk));
      // Every split of the round is settled before any draft is rewired, so a replacement that
      // depends on another draft split in this round is pointed at that draft's replacements.
      const settled = Array.map(outcomes, ({ draft, own, split }) =>
        Option.match(split, {
          onNone: () => ({
            draft,
            judgments: own,
            replacements: Option.none<ReadonlyArray<TaskDraft>>(),
          }),
          onSome: (replacements) =>
            Option.match(discardedFor(draft, replacements), {
              onNone: () => ({
                draft,
                judgments: notedSize(
                  own,
                  "split",
                  `split into ${Array.length(replacements)} drafts: ${quoted(Array.map(replacements, Struct.get("title")))}`,
                ),
                replacements: Option.some(replacements),
              }),
              onSome: (why) => ({
                draft,
                judgments: notedSize(own, "none", `the split was discarded: ${why}`),
                replacements: Option.none<ReadonlyArray<TaskDraft>>(),
              }),
            }),
        }),
      );
      const byTitle = HashMap.fromIterable(
        Array.map(settled, (outcome) => [outcome.draft.title, outcome] as const),
      );
      const splits = HashMap.fromIterable(
        Array.getSomes(
          Array.map(settled, ({ draft, replacements }) =>
            Option.map(
              replacements,
              (some) => [draft.title, Array.map(some, Struct.get("title"))] as const,
            ),
          ),
        ),
      );
      const next = {
        added: Array.flatten(Array.fromIterable(HashMap.values(splits))),
        current: Array.flatMap(state.current, (entry): ReadonlyArray<Judged> => {
          const kept = (own: ReadonlyArray<Judgment>) => [
            { draft: rewired(entry.draft, splits, Option.none()), judgments: own },
          ];
          return Option.match(HashMap.get(byTitle, entry.draft.title), {
            onNone: () => kept(entry.judgments),
            onSome: (outcome) =>
              Option.match(outcome.replacements, {
                onNone: () => kept(outcome.judgments),
                onSome: (replacements) =>
                  Array.map(replacements, (replacement) => ({
                    draft: rewired(replacement, splits, Option.some(entry.draft.title)),
                    judgments: [],
                  })),
              }),
          });
        }),
        replaced: Array.appendAll(
          state.replaced,
          Array.flatMap(settled, (outcome) =>
            Option.isSome(outcome.replacements) ? outcome.judgments : [],
          ),
        ),
      };
      return { state: { current: next.current, replaced: next.replaced }, added: next.added };
    });

  const sections = yield* rounds<Sections>(
    { judgments: [], renames: [], spec: input.spec },
    input.specGenerated ? sectionIdsOf(input.spec) : input.written,
    sectionRound,
  );
  const drafts = yield* rounds<Drafts>(
    {
      // A draft names the sections it builds by ID, so a split section is named by its replacements.
      current: Array.map(input.drafts, (draft) => ({
        draft: Struct.evolve(draft, { specSections: (ids) => renamed(ids, sections.renames) }),
        judgments: [],
      })),
      replaced: [],
    },
    Array.map(input.drafts, Struct.get("title")),
    (state, pending, round, phase) => draftRound(sections.spec, state, pending, round, phase),
  );
  const routedDrafts = Array.map(drafts.current, (entry) => routed(entry, config));
  return {
    asked: yield* Ref.get(asked),
    drafts: Array.map(routedDrafts, Struct.get("draft")),
    judgments: Array.flatten([
      sections.judgments,
      drafts.replaced,
      Array.flatMap(routedDrafts, Struct.get("judgments")),
    ]),
    spec: sections.spec,
  } satisfies Refined;
});

/** The input as it came, with no judgments: what `refine` returns when it cannot judge. */
const unchanged = (input: RefineInput): Refined => ({
  asked: [],
  drafts: input.drafts,
  judgments: [],
  spec: input.spec,
});

/**
 * `refineWith` over `Judge.live`. Without `TYPESAFE_API_KEY` or `judge.gatewayTokenEnv` the judge cannot be built, and the
 * input comes back unchanged with no judgments; the `Planner` is never called.
 */
export const refine = (input: RefineInput, config: Config) =>
  refineWith(input, config).pipe(
    Effect.provide(Judge.live(config)),
    Effect.catchTag("JudgeError", (error) =>
      Option.match(Option.fromUndefinedOr(error.target), {
        onNone: () => Effect.succeed(unchanged(input)),
        onSome: () => Effect.fail(error),
      }),
    ),
  );

/** Attach history to the final task ID so splitting and reordering cannot change exploration. */
export const historyRoute = (
  task: Pick<ManifestTask, "model" | "reasoning" | "humanGate" | "category" | "id">,
  routing: Config["routing"],
  outcomes: ReadonlyArray<MetricTask>,
  sample: number,
  at: DateTime.Utc,
  inputHash: Sha256Hex,
): Judgment => {
  const category = task.category ?? "uncategorised";
  const ranked = rankOf(category, historyCandidates(routing), outcomes, routing);
  const selection = historyChoice(ranked, task.humanGate.required, sample, routing.explore);
  const constraints = Array.getSomes([
    Option.some(`at least ${routing.minTasks} of the last ${routing.window} finished tasks`),
    Option.some(`first pass ≥ ${routing.thresholds.firstPass}`),
    Option.map(Option.fromNullOr(routing.thresholds.hours), (hours) => `median hours ≤ ${hours}`),
    Option.map(
      Option.fromNullOr(routing.prefer.ceilingUsd),
      (ceiling) => `cost per verified ≤ $${ceiling}`,
    ),
  ]);
  const base = {
    at,
    inputHash,
    target: { kind: "task", id: task.id },
    question: "history",
    round: 1,
    verdict: "pass",
    action: "none",
    answer: { unanswered: "Missing", description: "History is derived from recorded outcomes." },
    side: [],
  } as const;
  if (Option.isNone(selection)) return { ...base, message: `no history in ${category}` };
  const { choice, explored } = selection.value;
  const evidence = Array.map(
    ranked,
    (x) =>
      `${x.model} (${x.modelId}, ${x.reasoning}, ${x.harness}): ${x.tasks} tasks, ${Math.round(100 * x.firstPass)}% first pass, ${x.costPerVerified === null ? "unpriced" : "$" + x.costPerVerified.toFixed(2) + (x.subscription && routing.prefer.subscriptionsFirst ? " API-equivalent" : "") + " per verified"}, ${x.leftOut} left out`,
  );
  return {
    ...base,
    answer: { label: choice.model, probabilities: {} },
    action: routing.adaptive ? "routed" : "none",
    message: `${explored ? "exploring" : "history recommends"} ${choice.model} at ${choice.reasoning} (${routing.adaptive ? "applied" : "shadow"})`,
    history: {
      selectedHarness: choice.harness,
      candidates: Array.map(ranked, (x) => ({
        model: x.modelId,
        reasoning: x.reasoning,
        harness: x.harness,
        tasks: x.tasks,
        costPerVerified: x.costPerVerified,
        firstPass: x.firstPass,
        leftOut: x.leftOut,
      })),
      constraints,
      explored,
    },
    recommendation: {
      model: choice.model,
      modelId: choice.modelId,
      reasoning: choice.reasoning,
      source: "history",
      applied: routing.adaptive,
      evidence,
      policy: Array.join(constraints, ", "),
      uncertainties: [],
      alternative: { model: task.model, reasoning: task.reasoning },
    },
  };
};
