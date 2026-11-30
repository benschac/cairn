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
5. Use `judge` to review the plan and `stats` to inspect attempts and cost. Use `link`, `note_add` and `note_resolve` to keep evidence attached to its target. Use `serve_start` and `serve_stop` to manage the local reader.

For `not-initialized`, initialize the selected repository. For `invalid-input`, correct the identified field. For `stale-decision`, run planning again and relay the new review. For `unknown-decision` or `decision-used`, read the current state before continuing. After cancelling an MCP request, call `status` and inspect the files named in its interruption warning before retrying. Use each error's hint for further recovery. Model calls may incur cost.

For `not-a-repository`, restart in the correct Git checkout. An `already-initialized` workspace is ready to use. Run `ids` to fix `missing-ids`. Check task and section IDs for `unknown-task` or `invalid-link`. For `missing-file`, `malformed-file`, `unreadable-file` or `file-error`, inspect the named path and its permissions. Relay `judge-flagged` to the person reviewing the plan. For `manifest-refused`, `respec-refused`, `part-refused`, `accept-refused` or `planner-refused`, planning refused the request as given: follow the hint, change what it names and call `plan` again. Use the operation’s hint for `plan-failed`, `judge-failed`, `stats-failed` or `note-failed`. For `serve-failed` or `port-in-use`, check the repository and select a free viewer port. After `internal` or a returned `cancelled`, inspect `changed` and call `status` before retrying.
