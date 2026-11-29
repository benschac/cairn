# Schemas from the model

A schema is a value, so the shape of one model call's reply can come from somewhere else: from
the model's previous reply, from config or from the PRD. Give the model a small, closed vocabulary
for describing fields, hydrate its description into a real `Schema` at runtime, and ask for a
value of that schema. Both calls are ordinary structured output; the only new piece is the
function that turns a description back into a `Schema`.

Source: Harry Solovay, "Advanced Effect Design Patterns", Effect Miami 3, chapter XII "Schemas
from the model", from [40:59](https://youtu.be/_tSGby_q890?t=2459). The code below is rewritten
against the installed `effect@4.1.6`. It was type-checked in `packages/cli` and run there with
the scripted `LanguageModel` of `packages/cli/test/fixtures/scripted-language-model.ts`; the
JSON Schema shown is what `Tool.getJsonSchemaFromSchema` produced. Read the declarations before you
copy a call: `generateObject` in `node_modules/effect/dist/ai/LanguageModel.d.ts`, and
`Struct`, `Literals`, `annotate`, `makeFilter` through `core-index.md`.

## The shape

```ts
import { Array, Effect, Record, Schema } from "effect";
import { LanguageModel } from "effect/ai";

// 1. The closed vocabulary: the only things the model may say about a field.
const FieldType = Schema.Literals(["string", "number", "boolean", "string[]", "number[]"]);
const Field = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z][A-Za-z0-9]{0,39}$/)),
  type: FieldType,
  description: Schema.String,
});
const Shape = Schema.Struct({
  title: Schema.String,
  fields: Schema.Array(Field).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
}).check(
  Schema.makeFilter(({ fields }) =>
    Array.length(Array.dedupe(Array.map(fields, (f) => f.name))) === Array.length(fields)
      ? undefined
      : "Each field needs a name of its own.",
  ),
);
type Shape = typeof Shape.Type;

// 2. Hydrate: one schema per word of the vocabulary. `satisfies` keeps the table total.
const types = {
  string: Schema.String,
  number: Schema.Finite,
  boolean: Schema.Boolean,
  "string[]": Schema.Array(Schema.String),
  "number[]": Schema.Array(Schema.Finite),
} satisfies Record<typeof FieldType.Type, Schema.Top>;

const hydrate = ({ title, fields }: Shape) =>
  Schema.Struct(
    Record.fromEntries(
      Array.map(
        fields,
        (f) => [f.name, types[f.type].annotate({ description: f.description })] as const,
      ),
    ),
  ).annotate({ title });

// 3. Two steps: the second reply's shape is decided by the first.
const invent = (world: string) =>
  Effect.gen(function* () {
    const { value: shape } = yield* LanguageModel.generateObject({
      objectName: "Shape",
      prompt: `Describe the metadata worth tracking for ${world}.`,
      schema: Shape,
    });
    const { value } = yield* LanguageModel.generateObject({
      objectName: "Value",
      prompt: `Invent ${world}.`,
      schema: hydrate(shape),
    });
    return { shape, value };
  });
```

What the provider receives for step two, through `toCodecOpenAI` or `toCodecAnthropic` (both gave
the same):

```json
{
  "type": "object",
  "title": "StoryWorld",
  "properties": {
    "name": { "type": "string", "description": "The world's name" },
    "peoples": { "type": "array", "items": { "type": "string" }, "description": "The peoples" }
  },
  "required": ["name", "peoples"],
  "additionalProperties": false
}
```

## Two halves

The pattern has a cheap half and a full one. Most of what prddd could use is the cheap half.

- **Shape from data: one call.** The fields are known at runtime but not at compile time: config,
  the PRD, the IDs of a part, the previous reply. Build the schema from that data and make one
  `generateObject` call. A list becomes `Schema.Literals(list)`, an enum the provider is held to,
  instead of a string the prompt describes and a filter refuses afterwards.
- **Shape from the model: two calls.** The fields depend on the model's reading of the input, as
  in the talk. Ask for a `Shape`, hydrate it, ask for the value.
- **Decision models.** A `Decision.make` definition is a value too. Building its decisions or its
  `criteria` from data is the same move; `taskQuestions` in
  `packages/core/src/judging/questions.ts` builds the `model` question's labels from
  `judge.models`. See [decision-models.md](decision-models.md).

## Rules

- **Keep the vocabulary closed and small.** Each word maps to one schema in a total table
  (`satisfies Record<FieldType, Schema.Top>`), and each must produce JSON Schema every provider
  accepts in strict mode: no optional keys (use `Schema.NullOr`), no `Schema.Record` (strict mode
  requires `additionalProperties: false`), no unions the provider rejects. Add a word only when a
  use needs it, such as `oneOf` with its `options`, hydrated to `Schema.Literals`.
- **Constrain field names.** A name becomes a key of the second reply and of whatever stores it. The
  pattern `^[a-z][A-Za-z0-9]{0,39}$` keeps out `__proto__`, spaces and empty names, and the
  filter refuses duplicates.
- **Not every check reaches the provider.** `isMinLength` and `isMaxLength` on an array become
  `minItems` and `maxItems`; `isPattern` becomes a sentence in the field's `description`; a
  `makeFilter` is not sent at all. What is not sent is still checked when `generateObject`
  decodes the reply, so a reply that breaks it fails with a decode error. The planner sends such a
  reply back once (`packages/cli/src/planner.ts` with `packages/cli/prompts/retry.md`); do the same, and put the rule in
  the prompt or the field's description so the first reply can meet it.
- **`Schema.Literals` needs a non-empty list.** Guard a list from data with
  `Array.isReadonlyArrayNonEmpty` and decide what an empty list means before you hydrate.
  `Decision.classify` needs two labels or more.
- **Watch the enum's size.** Providers cap enum values and their total length in strict mode. A
  part's PRD IDs fit; every ID in a large PRD may not. Measure the JSON Schema before relying on it.
- **The value's type is wide.** The compiler knows only `{ readonly [x: string]: unknown }`-like
  types for a hydrated struct, so read the value through the shape (`Array.map(shape.fields, ...)`),
  not by a property name written in code. Code that needs a field by name should have a static
  schema instead.
- **Store the shape, not the schema.** A `Shape` is data that encodes and hashes like any other;
  a `Schema` is not. Keep the shape beside the value and hydrate again to decode a stored value.
  Changing the vocabulary is a contract change: version it like any file format.
- **Code decides.** The model fills the shape; code still decides what a value does. As with
  decision models, a value from a hydrated schema is evidence, never an approval or a gate.
- **Don't use it where the shape is static.** A reply whose fields are fixed at compile time
  (`TaskDrafts`, `IndexProse`, `StatementDrafts`) gets a schema in `packages/contract`. A first
  call that only restates a known shape is a round trip for nothing.
- **Tests never call a provider.** Script both replies with `scripted` from
  `packages/cli/test/fixtures/scripted-language-model.ts`. Assert the value decodes through the
  hydrated schema, and that a second reply that does not fit the first (a `"high"` where the shape
  said `number`) fails. A property with `it.prop` over `Shape` can check that the hydrated
  struct's keys are exactly the shape's names.
- **Use Effect's collections.** The slide writes `Object.fromEntries(fields.map(...))`; here it is
  `Record.fromEntries(Array.map(...))` (see [checklist.md](checklist.md)).

## Where prddd uses it, or should

Checked against `main` at `6341fe6` on 2026-11-26. `pnpm tasks <id>` shows a task's current state.

### Written

| Where | What it does | How it stands against the pattern |
| --- | --- | --- |
| `packages/core/src/judging/questions.ts` (`taskQuestions`) | Builds the `model` question's `Decision.classify` criteria from `judge.models`. | Shape from data, for a decision model. |
| `packages/cli/src/cli-model.ts` (`jsonSchemaOf`) | Turns whatever schema `generateObject` is given into JSON Schema with the provider's codec, for the Claude and Codex CLIs. | A hydrated schema reaches the CLI planners with no change. |

### A runtime rule that could be in the schema

Each of these refines a static schema with `Schema.makeFilter` from runtime data, so the provider
sees a free string, the model may write anything, and a wrong reply costs a retry. Hydrating the
data into the schema puts the rule in the JSON Schema the provider is held to. The filter can stay
as the check on decode.

| Where | Now | Hydrated |
| --- | --- | --- |
| `packages/cli/src/planner.ts` (`inCategories`, t137) | `category` is a `NonEmptyString` "one of the categories the prompt lists"; a filter refuses others. | `category: Schema.Literals(names of config.categories)`. The provider can only answer with a listed category. |
| `packages/cli/src/planner.ts` (`draftsInPart`) | `prdSections` and `specSections` are any IDs; a filter refuses IDs outside the part and the sections being drafted. | Each is an array of `Schema.Literals` over the part's IDs and the spec sections to draft. Mind the enum size for a whole-PRD run. |
| `packages/cli/src/planner.ts` (`statementDraftsOf`) | `statements` is an array of `{ target, drafts }`; a filter requires exactly one item per target and no other target. | A struct keyed by the target IDs, `Schema.Struct(Record.fromEntries(targets → Array(String)))`. "Exactly one per target" is then `required` plus `additionalProperties: false`, and the filter goes. |
| `packages/contract/src/manifest.ts` (`TaskDraft.model`) | `model` is a `NonEmptyString` "named as in the config's model table". | `Schema.Literals` of the configured model names, built where the planner builds the draft schema. |
| `packages/cli/src/planner.ts` (`indexProseOf`) | Item IDs must start with the section's ID and `#`, checked by a filter. | A per-section `isPattern`. It reaches the provider only as a description, so the gain is small; the filter is enough. |

### In the PRD and spec, not built yet

| Task | Spec section | What the pattern gives it |
| --- | --- | --- |
| t176, t178 Planning's questions as resumable decisions | `spec.cli.agent-access.review-checkpoints` (`prd.agent-access`) | `ContinueInput.answers` is a `Record<StatementId, ...>` that accepts any statement ID. Hydrate the answers schema per decision: keys are the drafts in `review.drafts`, so an answer about a statement the decision did not ask about fails to decode. Return its JSON Schema with the decision, and an MCP client can show it as a form (MCP elicitation takes a flat JSON Schema of strings, numbers, booleans and enums: the talk's vocabulary). The CLI's `--answers <file.json>` decodes through the same schema. |
| t179 `prd mcp` | `spec.cli.agent-access.mcp-server` | The same: a tool result that needs a person's answer carries the hydrated schema of the answer, and the continuation decodes with it. |
| t143, t145 Model catalog and routing | `spec.judging.model-catalog` (`prd.judging-the-plan.routing`) | `routeOf` requires "that the chosen reasoning setting is one the model supports", and `set <task> <model> [reasoning]` refuses a model outside the eligible set. Hydrate the rule: a union over `eligibleOf(...)` of `{ model: Literal(name), reasoning: Literals(model.reasoning) }`, for the planner's draft and for decoding the override. The `model` question already classifies over the eligible names, which is the decision-model half. |
| t135 Statements in briefs, status and `prd approve` | `spec.planning.done-when.statements-in-briefs-and-reviews` (`prd.done-when.tracing`) | A task's statements are a shape someone already wrote: the planner drafted them and the person confirmed them. A review of the task can ask for a value of it: one field per statement ID, `{ met: boolean, evidence: string }`, so a reviewer, model or person, answers every statement and no other. Approval stays one act (the spec says so); this is the shape of a review, not of the gate. |
| t126, t170 Notes, second-model review | `spec.sessions.notes`, `spec.viewer.notes` (`prd.viewer.notes`) | A second-model review that writes notes could ask for that per-statement value, anchored to the task, instead of free text. The note's own schema stays static. |
| Judging checkpoint 1 | `spec.judging.checkpoints` (`prd.judging-the-plan`) | The decision-model half: one `Decision.probability` per statement a section implements ("the section's tests prove this statement"), built from `spec.json`, beside the fixed `sectionQuestions`. |

### Beyond the PRD, would need a PRD change first

- **The questions an agent would ask.** Checkpoint 1 asks whether "an agent could build it without
  asking a question" and only reports the answer. The full pattern fits here: ask the planner for
  the questions an agent would need answered, as a `Shape` whose fields are the questions
  (`boolean`, `oneOf` with options, `string`), hydrate it, and ask the person (terminal, viewer or
  MCP form) or the planner from the PRD. The answers go into the spec section as text, so the spec
  step reads them from the file, as it does statements. The PRD reports and does not ask.
- **Fields a PRD wants tracked.** The talk's own example, "describe the metadata worth tracking",
  maps to per-PRD task fields: a payments PRD may want `needsPciReview: boolean` on each task, a
  migration PRD `rollbackPlan: string`. The planner proposes the shape once per PRD, a person
  confirms it in `.cairn/config.json`, and the planner's `TaskDraft` schema is extended with the
  hydrated fields. The manifest would need a home for them. No PRD section asks for this.

### Not a fit

Written down so it is not looked for again:

- Every planner call whose reply has a fixed shape: `TaskDrafts`, `SplitDrafts`, `IndexProse`,
  `StatementDrafts` and the spec text. Their schemas live in `packages/contract`.
- Session readers for each agent (`prd.refactors.optional-services`, the adapters to come). Each
  harness's log format is known when its reader is written; a model-proposed parser for an unknown
  format is a guess at a security boundary (`prd.redaction`).
- Conflict scores, human-path detection and lint: code over config and git, no model.
- Failure reasons, verdicts and judgments: fixed vocabularies in the contract.
- Comparing planners or decision providers: see [compare-models.md](compare-models.md).
