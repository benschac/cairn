# Human gates

Mark a requirement or spec item with `<!-- human -->` when a person must approve its work. Configure `humanPaths` in `.cairn/config.json` for sensitive file patterns such as migrations or CI workflows. Inspect each task’s gate reasons in the manifest to see the tag or path that triggered it.

When the adapter finishes a gated task, it reports `blocked_on_human`. Keep dependent tasks waiting while the reviewer checks the diff, the promised result, and the relevant tests. Use the task ID shown by status:

```sh
prd status
prd approve t12
```

Approval records the reviewer from Git’s configured user name and appends a human event to the shared log. The CLI accepts approval only for a task waiting on a person. Branch review, CI, and landing still follow your repository’s rules.
