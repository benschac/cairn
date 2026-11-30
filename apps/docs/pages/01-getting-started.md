# Getting started

Start in a Git repository with the prddd CLI on your path. Run this once in a new project:

```sh
prd init
```

Open `.cairn/prd.md`. Replace the template with a goal, the requirements someone can verify, and any explicit exclusions. Give the planner one small feature first. In this repository you can run the local CLI as `pnpm prd`.

The default planner uses the Claude CLI. Sign in to that CLI first, or configure the Codex CLI or an API provider as described in [Planning](/docs/planning/). The first plan assigns heading IDs and writes the spec.

```sh
prd plan
```

Read the planner’s questions about what counts as done. At the first review, check the proposed spec against the PRD. At the task review, check which files each task owns, what it needs, and where a person must approve it. Accept the stack when those boundaries make sense.

```sh
prd lint
prd status
```

Give the resulting manifest to your orchestrator. It starts ready tasks on their branches, records progress and commits, and waits for required approvals. In the prddd repository, run `pnpm check` at the stack top and publish with `gt submit --stack`. After each PR passes CI and has its owner’s review, inspect the landing report with `pnpm land --branch <top-branch>`. The owner authorizes the final push. Other repositories can use their own review and landing workflow.

Continue with [Planning](/docs/planning/) or [Writing an orchestrator adapter](/docs/orchestrator/).
