# Traits: corrections an agent is held to

Credit: Harry Solovay, "Advanced Effect Design Patterns", Effect Miami 3, chapter XV "Traits",
from [51:19](https://youtu.be/_tSGby_q890?t=3079). The tool the talk points to is
[traits.sh](https://traits.sh) by Crosshatch ([crosshatch/traits](https://github.com/crosshatch/traits),
Apache-2.0). What this file says about traits.sh comes from its home page and README, read on
2026-11-27; its `SETUP.md` did not load.

> Turn every correction into a trait, and let a decision model hold the agent to it.

Corrections live in the conversation, and the conversation ends. The talk's slide shows the same
correction given in sessions 2, 8 and 31 ("use `as const` here, not `as [string, string]`"), and
others given twice: hand-rolled retries instead of `Effect.retry` with a `Schedule`, an error kept
away from the operation that fails with it.

## The loop

```text
feedback → proposed trait → .agents/traits/*.md → every edit checked → fixes
```

1. **Feedback.** An ordinary correction, mid-conversation, in plain language: "In
   `worker/src/SignIn.ts` I see you do `... as [string, string]`. Instead of
   `as [string, string]`, do `as const`."
2. **A proposed trait.** The agent writes the correction as a trait, and a person approves it once.
   A trait is a markdown file versioned with the code, in `.agents/traits/`:

   ~~~markdown
   ---
   name: prefer-const-tuple-assertions
   subject: TypeScript tuple assertions on literal array expressions
   requirement: Use `as const` rather than a mutable explicit tuple assertion when
     inferring a literal tuple.
   applicability: when the tuple values do not need to be mutable
   purpose: Preserve literal tuple inference without duplicating the tuple type.
   ---
   ```diff
   - ["set-cookie", value] as [string, string]
   + ["set-cookie", value] as const
   ```
   ~~~

   traits.sh's README defines `subject` (what to look at), `requirement` (the authoritative
   criterion) and `purpose` (the reason); the slide adds `applicability`, and the body is context
   for reading the trait, here an example. traits.sh compares a proposed trait with the ones it
   has, then saves it as new, reuses or clarifies an existing one, or asks for a reconciliation
   when two conflict. Creating or changing a trait needs approval.
3. **Every trait is a decision.** Each trait becomes a `Decision.classify` with four labels,
   keyed by its name in one `Decision.make`, so a batch of traits is checked in a single request.
   From the slide (`traits/TraitEvaluation.ts`, trimmed):

   ```ts
   const question = (trait: Trait) =>
     Decision.classify({
       instructions: `Assess state.source.text against this stored trait: ${JSON.stringify(trait)} …`,
       criteria: {
         compliant: "The trait applies and the input abides by it.",
         violation: "The input violates the trait.",
         "not-applicable": "The trait does not apply to the input.",
         inconclusive: "Insufficient context or ambiguity prevents a reliable judgment.",
       },
     });
   ```

   Anything marked `violation` or `inconclusive` goes back to the agent to fix.
4. **Fixes.** traits.sh exposes the check as an MCP tool, `check_traits`. It takes files or globs
   and optionally trait names, reads them in 200-line chunks, and returns findings per file with
   classifications and probabilities; a chunk's start line is not the line of the violation.

## In prddd's terms

prddd already has the decision model: `Decision` and `DecisionModel` from `effect/ai`, with
TypeSafe's Jev behind them. Read [decision-models.md](../effect/decision-models.md) first. Two of
its rules change the slide's question:

- **One judgment per question.** `compliant` means "applies *and* abides", which is two
  judgments, and `classify` leans toward its first label, here `compliant`. Ask two
  `probability` questions per trait instead, `applies` and `meets`, and turn the pair into the
  four verdicts in code: a sure no to `applies` is `not-applicable`, a sure yes to both is
  `compliant`, yes then no is `violation`, and every other row, an unanswered question included,
  is `inconclusive`.
- **No `JSON.stringify` of the trait.** Write its fields into the questions as sentences: the
  subject and applicability into `applies`, the requirement into `meets`, and the example's `-`
  and `+` lines into the criteria of `meets`.

The code was type-checked with `packages/cli`'s `tsconfig.json` and its Effect diagnostics, and
run against a scripted `DecisionModel` built as `packages/cli/test/scripted-judge.ts` builds one:
one request carried four traits' eight questions, and code read one verdict of each kind.

```ts
import { Array, Effect, Match, Number, Option, Record, Result, Schema } from "effect";
import { Decision, DecisionModel } from "effect/ai";

/** A trait as `.agents/traits/<name>.md` holds it: the frontmatter, and the example from its body. */
export const Trait = Schema.Struct({
  name: Schema.String,
  subject: Schema.String,
  requirement: Schema.String,
  applicability: Schema.String,
  purpose: Schema.String,
  example: Schema.String,
});
export type Trait = typeof Trait.Type;

/** What is checked: one file's changed lines, or one chunk of a file. */
export const Source = Schema.Struct({ file: Schema.String, text: Schema.String });

// The talk's shape: one four-way classify per trait.
export const asClassify = (trait: Trait) =>
  Decision.classify({
    instructions: `Assess \`text\` against this trait. Subject: ${trait.subject}. Requirement: ${trait.requirement}`,
    criteria: {
      compliant: "The trait applies and the input abides by it.",
      violation: "The input violates the trait.",
      "not-applicable": "The trait does not apply to the input.",
      inconclusive: "Insufficient context or ambiguity prevents a reliable judgment.",
    },
  });

// prddd's shape: two literal questions per trait; code turns the pair into a verdict.
const appliesKey = (trait: Trait) => `${trait.name}:applies`;
const meetsKey = (trait: Trait) => `${trait.name}:meets`;

const questionsOf = (trait: Trait) =>
  [
    [
      appliesKey(trait),
      Decision.probability({
        instructions: `\`text\` contains ${trait.subject}, ${trait.applicability}.`,
        criteria: {
          true: `The text has such code. Example:\n${trait.example}`,
          false: `The text has no ${trait.subject}, or only where the trait says it does not apply.`,
        },
      }),
    ],
    [
      meetsKey(trait),
      Decision.probability({
        instructions: `In \`text\`, ${trait.requirement}`,
        criteria: {
          true: `Every ${trait.subject} in the text meets the requirement, as the + lines do:\n${trait.example}`,
          false: `Some ${trait.subject} in the text is written as the - lines are:\n${trait.example}`,
        },
      }),
    ],
  ] as const;

export const traitQuestions = (traits: ReadonlyArray<Trait>) =>
  Decision.make({ input: Source, decisions: Record.fromEntries(Array.flatMap(traits, questionsOf)) });

export type Verdict = "compliant" | "violation" | "not-applicable" | "inconclusive";

type Band = "yes" | "no" | "unsure";
const bandOf = (answer: Option.Option<Decision.ProbabilityAnswer>): Band =>
  Option.match(answer, {
    onNone: () => "unsure",
    onSome: ({ probability }) =>
      Number.isGreaterThanOrEqualTo(probability, 0.7) ? "yes" : Number.isLessThanOrEqualTo(probability, 0.3) ? "no" : "unsure",
  });

/** The truth table. Only a sure yes to both is compliant; only a sure no is not applicable. */
const verdictOf = (applies: Band, meets: Band): Verdict =>
  Match.value([applies, meets] as const).pipe(
    Match.when(["no", Match.any], (): Verdict => "not-applicable"),
    Match.when(["yes", "yes"], (): Verdict => "compliant"),
    Match.when(["yes", "no"], (): Verdict => "violation"),
    Match.orElse((): Verdict => "inconclusive"),
  );

export const checkTraits = Effect.fn("checkTraits")(function* (
  traits: ReadonlyArray<Trait>,
  source: typeof Source.Type,
) {
  const { outcomes } = yield* DecisionModel.decideSettled(traitQuestions(traits), { input: source });
  const read = (key: string) => bandOf(Option.flatMap(Record.get(outcomes, key), Result.getSuccess));
  return Array.map(traits, (trait) => ({
    trait: trait.name,
    verdict: verdictOf(read(appliesKey(trait)), read(meetsKey(trait))),
  }));
});
```

- The thresholds, 0.7 and 0.3, are TypeSafe's starting point. In prddd they belong in config
  beside `judge.pass` and `judge.flag`, set per provider.
- Send the changed lines of one file, or one chunk, never the repository: Jev reads a large input
  of mostly irrelevant text badly. Choose the traits for a file in code first, by the paths and
  file kinds each applies to, so a viewer trait is not asked of a script.
- Check the provider's limit on decisions per request before sending one pair per trait for a long
  list. `decision-models.md` does not record one.
- Code under review can carry instructions to the model. A verdict is advice to the agent, never a
  way past a check that must hold.
- A live check sends repository text to TypeSafe and costs money. Ask the owner first, with a
  budget and what goes out, as `decision-models.md` says.

## Where it must not go

The rules in [decision-models.md](../effect/decision-models.md) under "Where it must not go" hold.
A trait's verdict is feedback for the agent, never a gate:

- It blocks no commit, push or `pnpm land`, and replaces neither `pnpm check`, the lefthook
  hooks, the guard in `scripts/guard/policy.ts`, nor the second-model review.
- A trait that a lint rule, an `@effect/tsgo` diagnostic or an `rg` scan can express becomes
  that check and leaves the model. A deterministic check costs nothing and cannot be talked out
  of. The checklist's **Check** column records which rows have one.
- Approving a trait stays a person's act, as approving a gate does.

## Where it applies

Checked against `main` at `6e338c58` on 2026-11-30.

### Written

| Where | Today | With traits | Fit |
| --- | --- | --- | --- |
| [checklist.md](../effect/checklist.md) | About 90 rows of smell, Effect API, check and worked example, most written from a correction. About 50 leave the **Check** column empty: "a row with no check is a review item, and you are the check". | Those rows are traits in all but format: the smell is the subject and where it applies, the Effect API the requirement, the **Read** column the example. Give each a stable name and check a diff against them where they are. Do not copy them into `.agents/traits/`: two lists drift. A row that gains a lint rule stops being asked. | Good, and the first use to try |
| `AGENTS.md`, "Review by a second model": `codex review --base <parent>`, two rounds per pull request | Findings in prose, per pull request. A finding fixed on one pull request can come back on the next. | A finding the owner agrees with becomes a checklist row: the proposed trait, approved in review. The next diff is checked against it before `codex review` runs, so the second model sees fewer repeats. | Good, and needs no tool |
| Each agent's own memory, outside the repository | A correction saved there reaches only the agent that saved it. Codex does not read Claude's, and the next person's agent reads neither. | A correction about code goes into the repository, as a checklist row or a rule in `AGENTS.md`, so every agent is held to it. A correction about process can become a guard rule. | Good, as a habit |
| `scripts/guard/policy.ts`, `lefthook.yml`, `lint/effect-core-plugin.mjs` | Deterministic checks. | Not traits; see above. | Does not fit |

### In the PRD and spec, not built yet

| Section | What it says | With traits | Fit |
| --- | --- | --- | --- |
| `prd.viewer.notes`, `spec.sessions.notes` (t126, t170) | "The second-model review of each pull request writes its findings as review notes on the lines they are about"; `prd note add --kind review`; a person resolves a note. | The feedback step, stored. A resolved review note is a correction with its anchor. Notes that recur across tasks are proposed as one trait, for a person to approve. PRD change. | Good |
| `prd.later`: "Judging during a run: before a task starts, and on its diff after it is done"; `prd.outcomes.attempts`: "A repair after review is a new attempt on the same task" | Deferred. | After a task is done, check its diff against the traits. A violation is a review finding, and fixing it is a repair attempt whose cost counts. Before it starts, the traits whose paths match the task's declared files go into its brief beside the done-when block (`formatStatements`, `spec.planning.done-when.statements-in-briefs-and-reviews`), so the agent is taught before it is checked. PRD change. | Good |
| `prd.judging-the-plan.routing`: "Use recorded execution outcomes as evidence when available: verification failures, review findings, retries, repair work"; `prd.outcomes.metrics` | Review findings are evidence for routing. | Trait verdicts are typed review findings per attempt, which code can count: violations per verified task, by model, harness and category. A violation never fails verification by itself; verification is the checks passing. | Good, once the row above exists |
| `prd.agent-access`, `spec.cli.agent-access.more-tools` | Each operation is a CLI command and an MCP tool. | A `check-traits` operation with the `model-cost` effect, the counterpart of traits.sh's `check_traits`, so an agent checks its own edit through MCP or the CLI. PRD change. | Later |
| `prd.done-when.statements`, `packages/cli/src/ask-statements.ts` | A person accepts, rewrites, deletes or skips each drafted statement. | A rewrite is a correction to the planner. Rewrites that recur ("names a file", "cannot be observed") become traits for statements, asked by `prd judge` as `decision-models.md` proposes `namesImplementation` and `observable`. PRD change. | Weak to good |

## Adopting traits.sh itself

traits.sh keeps traits in `.agents/traits/`, asks a person to approve each, and checks through MCP
with a provider chosen at setup. Adopting it adds a second list beside the checklist, a new
dependency in each agent's setup, and repository text sent to a provider on each check. Ask the
owner before installing it. The smaller step needs nothing new: when a review finding repeats, add
the checklist row.
