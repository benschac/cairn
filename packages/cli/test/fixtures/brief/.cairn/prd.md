## Deep links {#prd.deep-links}

Everything the viewer shows has a link, and links compose, so a person can send someone to an exact point: this passage of the PRD, then the spec section that implements it, then the line of the stacked diff that builds it.

Hosted links include the workspace and PRD identity; links to stored revisions and comments identify those resources too. A reference between PRDs does not imply a task dependency or grant access. Local links resolve within the current project, and the bridge maps them to the corresponding hosted document.

### What has a link {#prd.deep-links.targets}

- A PRD or spec section, or a PRD list item with an ID, by its ID.
- A done-when statement, by its ID. The PRD shows the statement without its `{#…}` ID, and wherever else the viewer names a statement, such as a task's done-when list, it links back to the statement in the PRD. {#prd.deep-links.targets.statements}

  Done when:

  - Opening the link to `prd.launch.workspaces#v3` scrolls the PRD to that statement and marks it, and the statement reads without its `{#…}` ID. {#prd.deep-links.targets.statements#v1}
  - Clicking a PRD section, list item or statement ID anywhere the viewer shows one, such as `prd.launch.workspaces#v3` in a task's done-when list or in a spec section's text, scrolls the PRD to it and marks it. {#prd.deep-links.targets.statements#v2}

- A passage: text selected in the PRD or the spec. Its link is the section ID and the quoted text, so it survives edits elsewhere in the document.
- A note or review in `cairn.db` (see the orchestrator contract), which opens where it is attached.
- A task, a stack, and a folded segment of finished tasks.
- A task's stacked diff, a commit's diff, a file in either, and a line or range of lines in that file, in the unified or the split view.
- A turn of an agent session.
