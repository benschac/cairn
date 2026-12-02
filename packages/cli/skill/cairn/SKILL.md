---
name: cairn
description: Use prddd to plan a Markdown PRD, relay decisions to its owner, check the plan and report task progress through the CLI or local MCP server.
---

# Work with a prddd plan

Launch the server locally. It accepts stdio requests for one repository per process. Bind it to the intended checkout with `prd mcp --repo <path>`. When you have a shell, you can use the CLI directly.

1. Use `init` or `prd init`. Let the person edit `.cairn/prd.md`. Run `ids` or `prd ids` to assign requirement IDs, then `plan` or `prd plan`.
2. For each `needs-decision`, give the person the full `review`. For statements, show each draft, its ID and owning section. For a spec, show the proposed sections and requirements they implement. For tasks, show the stack, judgments, dependencies and ordering decisions.
3. Wait for the person's answer. Continue with `plan_continue` using the decision ID. Pass `--yes` only on their explicit instruction. A rejected review stops the corresponding step. Apply an explicitly accepted section edit with `plan_accept`.
4. Run `lint` or `prd lint` and fix reported errors at their file and line. Use `status` or `prd status` to identify ready work and human gates. Tell the person the required action. Only a person runs `prd approve`.
5. Use `judge` to review the plan and `stats` to inspect attempts and cost. Use `brief` or `prd brief <task>...` to read the prompt a task starts from. Use `link`, `note_add` and `note_resolve` to keep evidence attached to its target. Use `serve_start` and `serve_stop` to manage the local reader.

## Change a planned PRD

When the person asks for behaviour the plan may already cover, settle that first, then change the PRD and plan only the change.

1. Look for the request in `.cairn/prd.md` and in the `implements` lists of `.cairn/spec.json`. Tell the person what covers it with `link` or `prd link`, not with file paths. If nothing does, say so.
2. Find the PRD section it belongs under. When the spec sections that implement that section have tasks that landed, add a list item ending in `{#}` under it rather than rewording the section: planning one part never rewrites built spec, so a reworded section plans nothing.
3. Write the item as what a person does and sees. Leave its done-when statements to `plan`, which drafts them and asks.
4. Run `ids` or `prd ids`, then `plan` or `prd plan` with the item's ID, from the repository's main checkout: the CLI reads `.cairn/` there even when started in a worktree. Relay the statements and both reviews as above.
5. Before the person accepts the tasks, check that each task is one behaviour a person could see, not one file; that one feature is one stack; and that no task waits on a task that landed. The judge's `matches`, `size` and `oneFeature` flags point at these.
6. Commit the PRD change with its plan. An item no spec section implements fails `lint`.

For `not-initialized`, initialize the selected repository. For `invalid-input`, correct the identified field. For `stale-decision`, run planning again and relay the new review. For `unknown-decision` or `decision-used`, read the current state before continuing. After cancelling an MCP request, call `status` and inspect the files named in its interruption warning before retrying. Use each error's hint for further recovery. Model calls may incur cost.

For `not-a-repository`, restart in the correct Git checkout. An `already-initialized` workspace is ready to use. Run `ids` to fix `missing-ids`. Check task and section IDs for `unknown-task` or `invalid-link`. For `missing-file`, `malformed-file`, `unreadable-file` or `file-error`, inspect the named path and its permissions. Relay `judge-flagged` to the person reviewing the plan. For `manifest-refused`, `respec-refused`, `part-refused`, `accept-refused` or `planner-refused`, planning refused the request as given: follow the hint, change what it names and call `plan` again. Use the operation’s hint for `plan-failed`, `judge-failed`, `stats-failed` or `note-failed`. For `serve-failed` or `port-in-use`, check the repository and select a free viewer port. After `internal` or a returned `cancelled`, inspect `changed` and call `status` before retrying.
