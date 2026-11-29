# Declaration dependencies for `separable`

**Recommendation.** Stop asking the judge `separable`; code answers it. Use the oxc AST that `declarationsOf` already parses, with an identifier walk that checks each identifier's parent and key: one file, syntax only, no new dependency. One declaration depends on another when it references it inside the file, as a type or a value, directly or through other declarations; two that only share a helper do not depend on each other. A pure function in core takes each declaration with what it uses, and the declarations each task's sections name, and returns "reorder the work", "split the file" or the hotspot alone, each with its reason. The cheapest first step was one paid run: today's question on the 54 replayed inputs, twice, scored against the truth code was scored on. It ran on 2026-11-29 and the judge did worse than always answering "reorder" (see "Judge baseline").

Written 2026-11-29. The numbers were rerun that day in `~/cairn-wt-142-r6` at `367523f`; the files read are identical on `main` at `c0a3bf5`. Nothing was installed. The only model calls are the judge baseline's 114 requests to `jev-1.14.0`.

## What the evidence shows

Truth for a past hotspot is "not separable" when two of its built tasks changed a common declaration, or one's changed declarations reach the other's. 54 source hotspots, over 28 files, had two or more built tasks.

| Measured                                                                                                    | Result                                                 |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `separable` verdicts ever recorded                                                                          | 0                                                      |
| Name matches the judge reads today that come only from a file path or prose                                 | 88 of 161                                              |
| Hotspots that were not separable                                                                            | 50 of 54                                               |
| Separable, where the file has one declaration or one that reaches 75% of the rest                           | 0 of 44                                                |
| Separable, in the other files                                                                               | 4 of 10 (`reader.ts` three times, `questions.ts` once) |
| In the 41 funnel hotspots: built pairs that changed a common declaration; built tasks that changed the root | 105 of 124; 73 of 117                                  |
| Code's rules (below): right, wrong, unanswered                                                              | 52, 0, 2                                               |
| Always answering "reorder"                                                                                  | 50 right, 4 wrong                                      |
| Hotspots a perfect per-task judge could still change                                                        | 2, for 310 requests in place of 64                     |
| Code-span names against what 108 built tasks changed                                                        | precision 44%, recall 7%; 73 tasks name nothing        |
| Truth under direct-only dependence                                                                          | the same on all 54                                     |
| In-file dependencies that exist only through another file                                                   | 0 in today's 30 source hotspots                        |
| Today's 37 hotspots under the rules                                                                         | 24 reorder, 1 split, 12 alone                          |

- **The file's shape carries the answer.** Where one declaration reaches most of the file, tasks met inside it every time. Every separable hotspot was in a file of many small exports.
- **Names are weak, so they are used only where the shape does not answer.** Without the shape rules, fewer than two tasks can be placed in 17 of today's 30 source hotspots.
- **The gain over a constant is small:** three "split" answers, all `reader.ts`, a reason on every line, and no request.

## Judge baseline

Today's `separable` question, asked of `jev-1.14.0` through `liveDecisionModel` on 2026-11-29. Each input is what `fileInputsOf` would have built at the plan's commit. Verdicts use the default thresholds: `flag` 0.3 and `pass` 0.7.

| On the 54 written hotspots | Right  | Wrong | Unanswered |
| -------------------------- | ------ | ----- | ---------- |
| Judge, run 1 and run 2     | 42, 43 | 3, 3  | 9, 8       |
| Code's rules               | 52     | 0     | 2          |
| Always "reorder"           | 50     | 4     | 0          |

- **The judge never said "split" on a written file.** Its three wrong answers are the three `reader.ts` hotspots, which are the three code splits correctly. Its input there shows two tasks both naming `Counts`, a word match on a shared type.
- **It cannot rank them either.** The four separable hotspots average 0.22 and the fifty others 0.15. No pair of thresholds gets more than 5 right without a wrong answer.
- **It is unsure where code is.** On the two hotspots code leaves unanswered, `diffView.ts` and `questions.ts`, it answered 0.52 to 0.62, so `touches` would have to do better than this question does.
- **It is not stable.** One verdict of 54 flipped between runs; probabilities moved by up to 0.07 and 11 of 54 were identical.
- **Files not written yet.** Of three, it said "split" once, in one run, for `main.ts` at 0.73, which was not separable.
- **Cost.** 126,080 input tokens and 2,508 output tokens, in 6 seconds. The gateway reports no price.

The run used three throwaway scripts, which are not kept: one built the inputs, one asked the judge and one scored the answers.

## Levels of tooling

| Level                                                                                   | Knows                                                                                                                         | Cost                                                                                                                                                            | On code that does not build                                                                    | Languages                           |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------- |
| Names only (today)                                                                      | Top-level names                                                                                                               | 2 ms for a 26 KB file                                                                                                                                           | Fatal syntax error: no names, read as an empty file                                            | JS, JSX, TS, TSX                    |
| **oxc AST plus a parent-aware walk (chosen)**                                           | In-file uses by name. On 175 source files: all 3,442 edges the TypeScript checker finds, 6 extra from shadowing, 0 missed     | 0.1 to 11 ms a hotspot file, 151 ms for the 175. `oxc-parser` 0.160.0 is already a dependency of `@prddd/cli`                                                   | Type errors do not matter. Fatal syntax error or conflict markers: no statements and one error | Same                                |
| Scopes over the oxc AST (`oxc-walker` 1.1.1, `@typescript-eslint/scope-manager` 8.74.0) | Would remove the 6 shadowed edges. `oxc-parser` itself exposes no scopes, symbols or references to JS                         | A new dependency; neither was run                                                                                                                               | As oxc                                                                                         | JS, TS                              |
| TypeScript 7.0.2 checker, one file or a project                                         | Resolved references, across files inside loaded projects                                                                      | 33 to 46 ms a file; 0.13 to 0.42 s to open a project. The only API is `typescript/unstable/sync`, renamed in 7.1; a root devDependency, not one of `@prddd/cli` | Recovers from syntax errors. A non-JS path kills the server                                    | JS, TS                              |
| `tsc --lsp`                                                                             | References; call hierarchy, calls only                                                                                        | 0.64 s a session and a hand-written JSON-RPC client                                                                                                             | Not probed                                                                                     | JS, TS; another server per language |
| tree-sitter                                                                             | The names its queries capture. Stock `tags.scm`: function, class and method definitions and call references. Resolves nothing | `web-tree-sitter` 0.27.2 and a grammar per language                                                                                                             | Not run                                                                                        | Any with a grammar                  |

Rows 1 and 2 and the TypeScript API were rerun; the rest is from the fact sheet. The richer levels buy 6 edges in 3,442, and cross-file paths that change no in-file answer here.

## What "depend on each other" means

A declaration depends on another when its statement references it in the file, as a type or a value, or reaches it through other declarations. The relation is directed. Two tasks depend on each other when both change one declaration, or one changes a declaration that depends on one the other changes.

- **Not connected components.** 19 of today's 30 source hotspots are one component, so that test never says "split". The question's own example stands: `historyOf`, `orderingsOf` and `hotspotsOf` reach none of each other, and two share only `taskIndexOf`.
- **Types count.** `pnpm check` fails on a changed type as on a changed value.
- **Through other declarations.** Direct-only gives the same truth on all 54 hotspots. Sections name 7% of what a task changes, so the wider reading errs toward "reorder", the cheap mistake.
- **One file is enough here.** A dependency between two declarations can leave the file only on an import cycle. One exists, ten viewer files with six of today's hotspots on it, and no in-file dependency runs through it.
- **Left out.** Module state (non-test source has no top-level `let` or `var`) and coupling across files, which `spec.planning.conflict-scores` and `ordered` cover.

## How the result feeds the decision

**Code decides all of it.** A task names a declaration when a code span in one of its sections' bodies holds the name as a word outside a file path. The first rule that holds decides:

1. The file has one declaration: reorder.
2. One declaration reaches `FUNNEL` (0.75) or more of the others: reorder. This rule answers when tasks name nothing or add something new.
3. Two tasks name the same declaration, or one names a declaration that depends on one the other names: reorder.
4. Two or more tasks name declarations and none of theirs depends on another's: split. Tasks that name none are listed, not checked.
5. Otherwise the hotspot alone, with why.

**The judge is asked nothing.** The question to test later is `touches`, one `probability` per declaration: "Building `task` changes the code of `<name>` in `path`." It would be asked only where rule 5 fires on a parsed file: 2 of 54 in the replay, 5 of 37 today.

**Reported** by `prd plan` in a `hotspots` block after `conflicts`. It is not a `Judgment`: it has no probability, and it runs with no judge configured, which today's report does not.

| Outcome              | Line                                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No (rules 1 to 3)    | `reorder the work: every declaration hangs under planCommand`, `reorder the work: 58 of 65 declarations hang under update`, `reorder the work: t126 and t151 both name prd` |
| Yes (rule 4)         | `split the file: t165 countsOf, currentOf; t184 planCountsOf, ranOf; t140, t190, t245 name none`                                                                            |
| Cannot tell (rule 5) | `fewer than two tasks name a declaration`, `not written yet: each task would create it`, `does not parse`, `not JavaScript or TypeScript`                                   |

## Failure modes

- **A task adds a declaration.** It has no node; 198 of the 522 declarations built tasks changed were new. Rules 1 and 2 still answer; elsewhere the task is listed as naming none.
- **File not written yet.** Alone. Of three built later, one was separable, so code does not choose.
- **Cannot be read safely.** Alone, as `unreadable`. `sourceOf` refuses a path that is not a regular file or leads outside the checkout, and a read that fails; today such a hotspot is left out with a warning. For a path that does not resolve it answers "not there" before it checks containment, so a dangling link, or a missing path beneath a link that leads outside the checkout, has to be told apart from a new file and reported as unreadable too. Review rounds found both halves of this.
- **Does not parse.** oxc returns no statements for the whole file, those before the error included, and at least one error; conflict markers do the same. `shapeOf` must read `errors`: errors with an empty body is `unparsed`, never "no declarations". A recoverable error keeps the body. The doc comment on `declarationsOf` says only what follows the error is lost.
- **Generated and additive files.** `hotspotsOf` already drops them.
- **Re-exports.** `export { a as b }` and `export * from` declare nothing. A file of only these is reported alone.
- **Unsupported languages, and files over 1 MiB.** Alone, with the reason. Today the first are asked with an empty list.

## Other languages

Not now, and no dependency to approve.

- prddd's four non-JS hotspots are CSS, JSON, Markdown and YAML.
- Stock `tags.scm` queries capture definitions and call references and resolve nothing. A missed edge is a false "split", the costly mistake.
- Nothing was loaded, so every runtime fact is unmeasured.
- For a customer repository the ask would be `web-tree-sitter` 0.27.2 plus one grammar per language, such as `tree-sitter-python` 0.25.0, for names only: rule 1 and the same-name half of rule 3, never "split". `FileShape` is language-neutral, so that is a CLI adapter.

## Data shape

```ts
// packages/core/src/separable.ts: plain values, no IO. Schemas, so `it.prop` can generate them.

/** A hotspot file as the CLI read it from the main checkout. */
export const FileShape = Schema.Union([
  Schema.Struct({
    /** Top-level declarations in order. `uses`: the other top-level names the statement references, as a type or a value. */
    declarations: Schema.Array(
      Schema.Struct({ name: Schema.String, uses: Schema.Array(Schema.String) }),
    ),
    kind: Schema.Literal("parsed"),
  }),
  Schema.Struct({
    kind: Schema.Literal("unread"),
    reason: Schema.Literals(["unsupported", "unwritten", "unreadable", "unparsed", "tooLarge"]),
  }),
]).pipe(Schema.toTaggedUnion("kind"));
export type FileShape = typeof FileShape.Type;

export const Separable = Schema.Union([
  Schema.Struct({
    declarations: Schema.Array(Schema.String), // the root, or where the two tasks meet
    kind: Schema.Literal("reorder"),
    rule: Schema.Literals(["oneDeclaration", "funnel", "sameDeclaration", "uses"]),
    tasks: Schema.Array(TaskId), // the pair; empty for the first two rules
  }),
  Schema.Struct({
    kind: Schema.Literal("split"),
    parts: Schema.Array(Schema.Struct({ declarations: Schema.Array(Schema.String), task: TaskId })),
    unplaced: Schema.Array(TaskId),
  }),
  Schema.Struct({
    kind: Schema.Literal("alone"),
    reason: Schema.Literals([
      "unsupported",
      "unwritten",
      "unreadable",
      "unparsed",
      "tooLarge",
      "empty",
      "unplaced",
    ]),
  }),
]).pipe(Schema.toTaggedUnion("kind"));
export type Separable = typeof Separable.Type;

/** Pure. `bodies` are the bodies of the task's spec sections. */
export declare const separableOf: (
  shape: FileShape,
  tasks: ReadonlyArray<{ readonly bodies: ReadonlyArray<string>; readonly id: TaskId }>,
) => Separable;

// packages/cli/src/declarations.ts, beside declarationsOf: `parsed`, or `unparsed` when oxc
// reports an error and returns no statements. `sourceOf` supplies the other `unread` reasons.
export declare const shapeOf: (path: string, source: string) => FileShape;
```

## Spec change

Applied to `.cairn/spec.md` on the branch `cairn/separable-in-code` on 2026-11-29, with `spec.json` and the demo trace rebuilt. In `spec.planning.conflict-ordering` the `Judging.` paragraph became:

> Hotspots. When `conflicts.hotspot` or more tasks that can run together share one source file, code says whether the file can be split; no model is asked. The CLI reads the file from the main checkout, and `shapeOf(path, source)` gives core each top-level declaration's name with the other top-level names its statement references, as a type or a value. `separableOf(shape, tasks)` is pure. One declaration depends on another when it references it, directly or through other declarations of the file; two that only share a helper do not depend on each other. A task names a declaration when a code span in one of its spec sections' bodies holds the name as a word that is not part of a file path. The first rule that holds decides:
>
> - The file has one declaration: `reorder the work`.
> - One declaration reaches `FUNNEL` (0.75) or more of the others: `reorder the work`.
> - Two tasks name the same declaration, or one names a declaration that depends on one the other names: `reorder the work`.
> - Two or more tasks name declarations and none of theirs depends on another's: `split the file`, with each task's declarations and the tasks that name none.
> - Otherwise the hotspot is reported alone, with why: fewer than two tasks name a declaration, or the file declares nothing, is not written yet, is not JavaScript or TypeScript, cannot be read safely, does not parse or is larger than 1 MiB. A file cannot be read safely when it is not a regular file, its path leads outside the checkout, its path is a link that does not resolve or lies beneath a link that leads outside the checkout, or the read fails. It is never taken for one not written yet, which is a path inside the checkout with nothing at it. A file does not parse when oxc reports an error and returns no statements.
>
> Plan output, after `conflicts`:
>
> ```text
> hotspots
>   packages/cli/src/main.ts           t126 t151 t179 t188 t227 t235 t266  reorder the work: t126 and t151 both name prd
>   apps/viewer/src/reader.ts          t140 t165 t184 t190 t245            split the file: t165 countsOf, currentOf; t184 planCountsOf, ranOf; t140, t190, t245 name none
>   apps/viewer/src/hosted/update.ts   t218 t219 t220 t221 t222 t223 t245  not written yet: each task would create it
> ```
>
> `separable` is no longer asked, by `prd plan` or by `prd judge`. The question and the `{ kind: "file"; path: string }` target stay in the contract so an older `judgments.json` still decodes. The result is only reported: `prd judge` builds no file input and writes no `file` judgment, so a hotspot never changes what `prd judge --strict` exits with. An older `file` judgment is read, left out of the `judgments.json` that `prd judge` writes, and never counted as a flag.

Also changed:

- In `spec.judging.questions`, the `File` row left the question table.
- In `spec.contract.judgments`, the `file` target's comment became "no longer asked", and the `question` comment became `"complete" and "separable" are no longer asked; an older judgments.json still decodes`.
- In `spec.judging.checkpoints`, the fourth checkpoint no longer lists `separable`.
- `prd judge` asked `separable` too, on its own, and `--strict` exits 1 on any flag, so a decided hotspot failed it. The section now says `prd judge` builds no file input, and that a hotspot never changes what `--strict` exits with. That is a change in behaviour. `Files:` and `Tests:` cover the command and its test. The second-model review found this.
- In `spec.planning.conflict-scores`, the comment on `conflicts.hotspot` says the plan reports the hotspot, not that judging asks about it.
- `Files:` gained `packages/core/src/separable.ts` and `packages/cli/src/declarations.ts`. `Tests:` gained properties: one declaration or a funnel never splits; adding a `uses` edge never turns "reorder" into "split"; an `unread` shape is always alone.
- `prd.conflicts.planning` said "Judging flags a plan where many parallel tasks share one file". It now says "The plan flags a file that many parallel tasks share", and the section's `writtenFrom` records the PRD section's new hash, as `prd plan --accept` would. Both review rounds found the conflict.
- `prd.conflicts.planning` gained a draft done-when statement, `prd.conflicts.planning#v1`: with no judge configured, `prd plan` on three tasks that each name a different, independent declaration of an existing file prints `split the file`. A test in the section proves it, and another checks that a configured judge is sent no `separable` request. The section's entry in `spec.json` (summary, requirements, artifacts, tests and decisions) was rewritten by hand from the new body, because recording the body's hash stops `prd plan` re-indexing it. A review of the whole stack found all three.
- `Tests:` also gained three that a review of the whole stack asked for: a pair of source fixtures, with three declarations named by three tasks, where adding one call turns "split the file" into "reorder the work", so a `shapeOf` that reads no dependencies fails and the funnel rule cannot be what decides; an older `separable` flag in `judgments.json` that no longer fails `prd judge --strict`; and a link that does not resolve, reported as unreadable.
- Three tasks build this, as a stack of their own that starts from `main`: t280 writes `separableOf` in core, t281 writes `shapeOf` in the CLI, and t282 prints the `hotspots` block and stops both commands asking `separable`.

## What to measure before committing

1. Done, see "Judge baseline": the judge got 42 and 43 right against always-reorder's 50 and code's 52, so code stands.
2. The funnel threshold on hotspots not used to choose it. `questions.ts` at 0.69 was separable and `model.ts` at 0.75 was not. From 0.75 to 1.0 nothing is wrong and 2, 7 and 14 go unanswered. `decision-models.md` warns against fitting a threshold to a handful of cases.
3. Truth by `git merge-tree` in place of hunk overlap.
4. One repository that is not prddd.
5. How often rule 5 fires on a parsed file. Only if often, try `touches` there.

## Where the notes disagreed

- **Judge or no judge.** Note B's ceiling, 16 of 55 hotspots, compares a perfect judge with plain word matches and direct-only links, which is not Note A's input. Against Note A's rules 2 of 54 stay open, for five times the requests, and a wrong `touches` answer can add a false "split" where none was separable.
- **Direct or transitive.** The data cannot tell them apart; the reading that errs toward "reorder" stays.
- **Not written yet.** Note B reports "reorder"; one of three was separable.
- **Corrections.** PR #340 merged on 2026-11-29, so nothing waits for it. Note A treats an import cycle through a hotspot as unlikely; six hotspots sit on one, though it carries no dependency.

## Not verified

- Truth uses each file's graph at HEAD and any hunk overlap. Only 6 of 54 hotspots had every task built, and the three "split" answers are one file, each with a task unplaced.
- The walk on another codebase, and every tree-sitter runtime fact.
- The judge baseline shares the truth's limits: four separable hotspots, three of them one file, and rules chosen on the same 54.

The probes were throwaway scripts in a session scratchpad and are not kept. They read the repository and wrote nothing to it:

- the rules replayed over history and over today's hotspots;
- file shape against truth, the threshold, the question's example, and oxc on files with errors;
- dependencies that run through other files, and import cycles;
- the oxc walk against the TypeScript 7 checker.
