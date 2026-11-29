# Graphify and code discovery

Findings from an assessment on 2026-11-29 of whether [Graphify](https://github.com/Graphify-Labs/graphify)
would help agents find their way around a codebase, and what Cairn should build on it. This file
records what was read, what was measured, what is predicted and not yet observed, and what to try
next, so the next session does not have to find it again.

Graphify was **not run**. Everything said about its behaviour comes from reading its source on the
`v8` branch that day. The Cairn numbers were measured on `main` at `25dafd4`, once each.

## The goal

An agent starts from a feature request, a symptom, an error message, a file or a symbol, and finds
the requirement, the code that owns the behaviour and the test. A later agent reuses that discovery.
This should work for agents building Cairn and for a team that brings an existing repository.

Cairn already records typed relations between PRD sections, spec sections, tasks and declared tests
(`packages/core/src/relation-index.ts`), and the viewer searches their text. The gap is the step
from those records to the code in the current checkout.

## Where it stands

- **Do not build a Graphify integration yet.** Cairn's commit trailers already answer the test case
  below in both directions, and Graphify's source says it misses the two hops that case turns on.
- **The manifest's file lists are the weak side of any join.** About half of what task commits
  touched is not in the task's `files`.
- **A trial is still worth an hour.** Graphify's symbol edges may help on a repository with no Cairn
  history, which is a new customer's first day. Nothing here measures that.

## The test case

"Where do I change which trailers a task commit requires?"

- `spec.status.trailer-check` implements `prd.orchestrator-contract`; its task is `t117`.
- The spec section and the task both list `scripts/trailers/commit-msg.ts`, its test and
  `lefthook.yml`. Both omit `scripts/trailers/check.ts`, which holds the rule (`refusal`,
  `trailerProblems`).
- `lefthook.yml` runs `scripts/trailers/commit-msg.ts`, which imports and calls `refusal` from
  `check.ts`. `commit-msg.test.ts` imports the rule and tests it.

A good answer gives the rule to edit, the hook that calls it, the requirement behind it and the test
that would catch a regression, and says which hops are declared, which are visible in source and
which are inferred.

## What Cairn already knows

The commit that added `check.ts`, `1b0df88`, carries `Cairn-Task: t117` and
`Cairn-Section: spec.status.trailer-check`. Git therefore maps the rule file to its task, its spec
section and, through the relation index, its PRD section, with nothing inferred.

| Measured on `main`                                               | Result       |
| ---------------------------------------------------------------- | ------------ |
| Commits carrying a `Cairn-Task` trailer                          | 118 of 382   |
| Tracked `.ts` files under `packages`, `apps` and `scripts`       | 356          |
| Of those, touched by at least one commit with a `Cairn-Task`     | 294 (83%)    |
| Tasks with trailered commits                                     | 100          |
| Of those, tasks whose commits touched a code file not in `files` | 68           |
| (task, file) pairs touched but not declared                      | 492 of 1,028 |

The last two rows count `.ts`, `.yml` and `.json` files and leave out `.cairn/`, the lockfile and
the demo trace. They include incidental edits, so they overstate how many files a task owns. They
do show that the trailer case is the norm: a task's `files` is what the plan expected, not what the
commits did.

Two lookups reproduce the case:

```sh
# files a task's commits touched
git log --format= --name-only --grep '^Cairn-Task: t117$' | sort -u

# tasks and sections whose commits touched a file
git log --follow --format='%h %(trailers:key=Cairn-Task,key=Cairn-Section,separator=%x2C )' \
  -- scripts/trailers/check.ts
```

A commit made on `main` outside a task's branch has no trailers; `06b3292`, the second commit to
touch `check.ts`, is one. Files only ever changed that way are the 17% the index cannot place.

## What Graphify is

A Python tool, Apache-2.0, installed from PyPI as `graphifyy` (two y's, per its README). It parses
code with Tree-sitter and writes `graphify-out/graph.json`, which an agent queries with
`graphify query`, `graphify path` and `graphify explain`. A separate, model-assisted pass reads
Markdown, PDFs and images. The repository had about 155,000 stars and 1,766 open issues on the day,
and its AST cache schema was at version 40, so the output format moves quickly.

### Symbol-level edges

This is the part worth having. Graphify makes a node for each declaration (function, class,
exported `const`) and records which named thing uses which, not only which file mentions which.

- `imports`: `commit-msg.ts` has `import { refusal } from "./check.ts"`, so the edge runs from that
  file to the `refusal` node in `check.ts`.
- `calls`: the `commitMsg` handler calls `refusal(each, trailers)`, so the edge runs from the caller
  to `refusal`.
- `contains`: `check.ts` contains `refusal`, `trailerProblems` and `trailersToAdd`, which ties each
  symbol to its file and line.

Each edge is tagged `EXTRACTED` when it is read from the syntax and `INFERRED`, with a score, when
a resolver had to choose among same-named symbols. With these an agent can ask who uses a symbol
(`graphify explain "refusal"`), what a function reaches, and how two symbols are connected
(`graphify path "commitMsg" "trailerProblems"`).

In this repository `rg "refusal"` gives the same answer in one search, because the names are
distinctive and everything is TypeScript. The graph earns more where names are common (`get`,
`handler`, `run`), where a symbol is re-exported or aliased, or where a repository mixes languages.

### Predicted hops for the test case

| Hop                                             | Prediction   | Basis in Graphify's source                                                                                                                              |
| ----------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lefthook.yml` to `commit-msg.ts`               | Missed       | `extractors/yaml_config.py` emits a node per key and `contains` edges only. A `run:` string never becomes an edge. `package.json` scripts are the same. |
| `commit-msg.ts` to `refusal` in `check.ts`      | Found        | TypeScript imports and calls are resolved; arrow-function constants count as callables.                                                                 |
| `commit-msg.test.ts` to the rule                | Found        | Same import resolution.                                                                                                                                 |
| Spec section to code                            | Missed       | `extractors/markdown.py` treats a backticked path as evidence for other matches. Only a Markdown link to a file creates an edge.                        |
| "which trailers a commit requires" to `refusal` | Agent's work | `graphify query` matches by case-folded substring and IDF over node labels. Its skill has the model pick tokens from the graph's vocabulary first.      |

One thing to check first in a trial: a call inside `Effect.gen(function* () { ... })` may be
attributed to the anonymous generator instead of the named handler. Most of Cairn's calls are
written that way. The step from a `Context.Service` to the Layer that implements it is not a call
at all, so no call graph will show it.

### Freshness and memory

- Graphify stamps each file with a content hash and re-extracts only changed files. A post-commit
  hook rebuilds code after each commit; documents wait for a manual `--update`.
- `graphify save-result` stores a question and its answer with an outcome (`useful`, `dead_end`,
  `corrected`). `graphify reflect` turns those into `graphify-out/reflections/LESSONS.md`, scored
  with a 30-day half-life and keyed to node labels. This is its answer to "a later agent reuses the
  discovery". A renamed symbol loses its lessons.

### The published benchmark

`BENCHMARKS.md` reports 82.0% key-fact coverage against 70.8% for a grep-and-read baseline. That is
six questions on one Python repository (ERPNext), in Graphify's own harness, graded by a model, with
no variance reported. It gives about 140K tokens per query for Graphify and no figure for the
baseline. It supports a trial and nothing more.

## What to use today

A short discovery skill, with nothing installed:

1. `pnpm tasks <id>`, or `jq` over the manifest, for a task's sections and declared files.
2. The two `git log` lookups above, by task and by file.
3. `rg` for the symbol, its importers and its tests.

## What is worth building

- **`cairn context`**, read-only, over the relation index plus an index from file to task to section
  derived from commit trailers. It returns a reading list and says for each hop whether it is
  declared in the plan, recorded in a commit or seen in source.
- **A lint** for a task whose commits touched code its `files` does not list. Writing the discovery
  back into the manifest is how a later agent reuses it.
- **Graphify as an optional source of symbol edges**, only if the trial supports it. In `core` that
  is a port; the adapter that reads `graph.json` lives outside. Its links are labelled as inferred
  and never shown as declared.

## Joining Cairn's records to a code graph

The repository-relative path is the right key. The checkout revision is the wrong test of
freshness.

- **Dirty worktrees.** A dirty tree never matches a commit. Compare each file's current content hash
  with the hash the graph was built from, and mark or drop a stale hop.
- **Renames.** The manifest keeps the old path. Follow the file with `git log --follow`, and lint a
  declared file that no longer exists.
- **Worktrees.** Each needs its own graph. A graph built in the main checkout is wrong for a task's
  worktree.

## The trial

Smallest first:

1. Build the graph AST-only in a scratch clone, with no semantic pass. Check the five hops in the
   table, the `Effect.gen` attribution, build time and graph size.
2. Rename `refusal`, run `graphify update`, and check that the old node is gone and how long it
   took.
3. Stop there if the import and call hops fail on Effect-style code.

If it passes, compare fresh agents on the same questions and checkout:

- **Three arms:** `rg`, git and file reads; the same plus the trailer skill; the same plus a
  prebuilt graph. Without the middle arm Graphify is only compared with the weakest baseline.
- **A fixed answer key,** written before any run: owner, entry point, test and requirement for each
  question. Two or three runs per arm.
- **Questions:** the trailer case in both directions; a request in user vocabulary that differs
  from the symbol names; a repository with no Cairn history; a follow-up after the owning symbol
  moved.
- **Measures:** correct and complete answers, wrong or unsupported links, tool calls, tokens,
  wall-clock time, and the cost of building and refreshing the graph.
- **Reuse, in two sessions:** a cold second agent asks a related question with and without what the
  first one saved. Compare Graphify's lessons file with a manifest whose `files` was corrected.
- **Decision rule:** adopt Graphify only if it beats the skill arm on correct answers, or cuts
  tokens materially at equal correctness, after its build and refresh cost is counted.

## If you run it

- Confirm the package name `graphifyy` against the project's README before installing.
- Do not run `graphify install --strict` or `graphify hook install` in this repository. The first
  denies `Read` and `Grep` until a graph query has run. The second writes under `.git/hooks`, which
  `scripts/guard/policy.ts` refuses.
- Use the local CLI. The hosted MCP endpoint sends the repository to Graphify's service.
- `graphify-out/` is not in `.gitignore`; keep the trial in a scratch clone.

## Not yet known

- Whether the predicted hops match what Graphify produces on this checkout.
- Build and refresh time for a repository this size, and what a query costs in tokens.
- Whether `graph.json` carries a schema version an adapter could pin to.
- How the model-assisted pass handles `.cairn/spec.md` and `.cairn/prd.md`, and what it costs.
