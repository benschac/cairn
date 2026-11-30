# The viewer and deep links

Open the sample below and select a requirement. Follow its spec sections to the tasks in the stack. Open a task to inspect its branch, commits and available diff. The embedded reader uses the demo repository’s plan. [Open this example in the full viewer](/section/prd.viewer).

```cairn-viewer
/section/prd.viewer
```

Use a deep link when a reviewer needs the same context. The CLI composes the arguments from left to right. For example, this link opens a PRD section, a task, and a line in its diff:

```sh
prd link prd.code-view t74 --file packages/cli/src/api.ts --line 40
```

Use `--base ""` to print just the path, or supply the base URL of the viewer hosting your trace. A path into a live local checkout depends on its available tasks and commits. Share a link to a viewer that has the same trace as the one you inspected.
