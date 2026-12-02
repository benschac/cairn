# prddd MVP {#prd.cairn-mvp}

A shared workspace for building from PRDs: write and discuss intent, turn it into a spec and stacked tasks, follow implementation, and share progress. The hosted service is the primary signup experience, with a source-available, self-hostable option and a local CLI for repository and agent workflows.

## Goal {#prd.goal}

Given a markdown PRD in a repo, produce a spec and a stack manifest, let the existing orchestrator execute the stack, and show a live view of which PRD sections are done, in progress, blocked, or waiting on a human. Every commit links back to its PRD section and to the agent session that produced it.

The PRD is where the team stays in sync on a feature. An engineering manager can see who contributed what and where someone needs help. Product can check which agreed behavior is complete and which decision is holding up the rest. A business teammate can read the same update in the language of the feature and explain its status without a checkout or an agent chat.

### Product priorities, in order {#prd.goal.priorities}

1. **Finish one feature together in a shared workspace.** Use a real RinkSide feature. A teammate can sign in, join the team workspace, find its PRD and return to the same private room by link. The room holds the agreed requirements, discussion and progress reported from the connected repo. Give engineering, product and business collaborators the access they need to follow the work in the browser. Start with agreed done-when statements and a reviewed stack. An engineer can open the PRD, act on the next task or decision, and see the result there. Build what breaks this shared workflow first.
2. **Prove the team can pick up where it left off.** Midway through the feature, have a second engineer use the room to pick up available work or review a blocked task. Have a product or business teammate use the same PRD to give a status update and name the next decision. Both should be able to do this without asking the first engineer for a recap. See whether the team chooses the PRD again for its next feature.
3. **Expand the hosted offering.** After the team workflow works, prioritize public discovery, cross-document navigation, paid-plan operation and supported self-hosting for the broader launch. Honor access, privacy and recovery requirements wherever team data is held. Further model routing, cost and conflict analysis, and additional clients can follow when a real run shows which problem they would solve.

Done when:

- Draft: With one requirement landed and a second waiting on a migration review, opening the feature's PRD shows both by name and identifies the decision the reviewer needs to make. {#prd.goal.priorities#v1}
- Draft: From an agent's review request in chat or the terminal, the reviewer follows one link to the requirement and task, reads its done-when statements, and opens the relevant diff. If expected evidence is missing, the PRD says what is missing. {#prd.goal.priorities#v2}
- Draft: After the reviewer records approval, returning to the same requirement shows the recorded decision and which dependent task can proceed. When the change lands, the PRD shows the landed commit without anyone copying a status update from chat. {#prd.goal.priorities#v3}
- Draft: A business teammate invited to the private RinkSide workspace opens the feature from its PRD list and can tell the team which behavior has landed, what is still waiting and whose decision is needed, without opening code or requesting a separate update. {#prd.goal.priorities#v4}

## Non-goals for v1 {#prd.non-goals-for-v1}

- No rich block editor, simultaneous collaborative text editing or automatic merging of offline text edits. Basic markdown editing and explicit save-conflict handling are enough for launch; live comments and agent progress are in scope.
- No section-level permissions, mixed public/private sections within one PRD, revision-specific guest review grants, or custom permission language. Access is granted to a whole PRD in v1.
- No Google Docs-style visual edit history, detailed per-character attribution or document branching UI. Durable revisions, a basic history list and restore are in scope.
- No agent-to-agent chat inbox. Coordination is orchestrator-assigned.
- No cloud-hosted agent execution or deployment of the software users build. Agents can run on their own machines and report into the hosted workspace. A workspace may hold PRDs connected to different repositories; one plan spanning several repositories is later work.
- No replacement of the existing orchestrator. This tool wraps it.

## Hosted launch {#prd.launch}

The first milestone uses the workspace, membership, private PRD rooms, discussion and live progress described here. The full hosted release adds the broader sharing, commercial and operational capabilities in [Product priorities, in order](#prd.goal.priorities). A person visits the hosted site, signs up, brings their PRDs and collaborators, discusses the work, follows progress and shares what they choose. Signup requires no checkout, Cloudflare account or deployment.

Done when:

- Draft: Visiting the hosted site and signing up lands a person in their own workspace without entering payment details, a Cloudflare account or a deployment. {#prd.launch#v1}

### Workspaces and PRDs {#prd.launch.workspaces}

- Sign-up gives a person a personal workspace. They can create or join team workspaces and switch between them. A workspace owns its PRDs, membership, repository connections and subscription.
- A workspace holds multiple independent PRDs. People can create a PRD, import markdown, rename and edit it, find it in the workspace and export its markdown. A PRD without a spec, manifest, task or repository is a valid document with discussion and sharing available.
- Each PRD has a stable identity independent of its title, with its own sections, spec, tasks, comments, revisions and room. Local section/task names can repeat in other PRDs; routes and lookups include document and workspace context.
- The existing reader is the per-PRD view inside the workspace. Empty states explain how to add a first PRD and how to connect implementation when wanted. A customer's workspace never silently falls back to the bundled demo.
- Basic browser markdown editing is available at launch. A save names the revision it was based on; a stale save is refused with the current revision and the person's draft preserved, rather than overwriting another person's work.

Done when:

- Draft: After signing up, a person sees their personal workspace, creates a team workspace named "Acme", and can switch between the two from the workspace switcher. {#prd.launch.workspaces#v1}
- Draft: Importing a markdown file as a new PRD called "Roadmap" shows it in the workspace's PRD list, where it can be renamed, edited, opened with comments and sharing available, and exported back to markdown without any spec, tasks or repository. {#prd.launch.workspaces#v2}
- Draft: When two people edit the same PRD and the second saves after the first, the second save is refused with a message showing the current revision, and their unsaved draft is still in the editor. {#prd.launch.workspaces#v3}

### Members, guests and agents {#prd.launch.membership}

- Workspace members are regular collaborators. Invitations, acceptance, removal and simple owner/admin/member roles are available in the UI. Whole-PRD access distinguishes reading, commenting and editing; managing access and approving human gates require explicit authority.
- Guests are invited to named PRDs as viewers or commenters without becoming workspace members. A guest cannot browse other private PRDs or the workspace's private membership and activity merely because they have a document invitation.
- Private document access is explained by the sharing UI: which workspace members or invited people can read, comment or edit. An invitation is bound to its recipient and scope; knowing a private PRD's URL grants no access.
- Agents have separate identities attributable to a human, with scoped and revocable credentials. An agent's effective permissions cannot exceed its delegation or the delegating person's current access. Agent sessions are not automatically human seats, and agent credentials cannot approve human gates.
- Removing a membership, guest grant or agent delegation stops subsequent protected reads, writes and live updates, including on existing connections. Content already delivered cannot be recalled.

Done when:

- Draft: An admin invites a colleague by email, the colleague accepts and appears in the workspace's member list with the member role, and removing them makes the workspace's private PRDs unavailable to them on their next action, including in a tab already open. {#prd.launch.membership#v1}
- Draft: A guest invited as a commenter on the PRD "Roadmap" can read and comment on it, but sees no other private PRDs, member list or activity of that workspace, and opening another private PRD's URL shows no access. {#prd.launch.membership#v2}
- Draft: An agent acting for a person can post progress to a PRD they can access, but its attempt to approve a human gate is refused, and after its credential is revoked its next update is rejected. {#prd.launch.membership#v3}

### Public and private PRDs {#prd.launch.sharing}

- A private PRD is available only to authorized members and invited guests. It is excluded from public discovery, search indexes and unauthenticated previews.
- A public PRD has a stable signed-out reading URL, can be indexed by search engines, appears in public discovery/search and has a useful title and social preview. Public means public, not an unlisted secret link.
- Sharing applies to the whole PRD. Comments inherit its visibility; anchoring a comment to a section does not create a section-level access rule. Public reading does not permit anonymous edits or comments: contributions require sign-in and the relevant grant.
- A person with sharing authority can change visibility. Before making a document public, the UI explains which current document content, discussion and associated planning views will become public. Code, agent transcripts and private repository access are separate permissions and are not enabled by publishing the PRD.
- Public access covers the current shared document and discussion, not an automatic release of every historical draft. Revision history remains available to authorized collaborators. Old comment anchors do not allow public readers to fetch a private revision; the UI makes clear that comment text itself becomes public.
- Changing a PRD to private stops new anonymous reads and removes it from prddd's public discovery and caches. The UI explains that external copies and search-engine caches cannot be recalled immediately.
- Enforce visibility on the server for documents, comments, attachments, search, previews and live updates. Never deliver private data and rely on the browser to hide it.

Done when:

- Draft: Signed out, opening a public PRD's URL shows the document and its comments with a proper title and social preview, and the PRD appears in public discovery; a private PRD's URL shows no content and it does not appear in discovery or search. {#prd.launch.sharing#v1}
- Draft: Choosing to make a private PRD public first shows an explanation of which document content, discussion and planning views will become public and that code, agent transcripts and repository access stay private. {#prd.launch.sharing#v2}
- Draft: Making a public PRD private again means a signed-out visitor reloading its URL no longer sees it, it is gone from public discovery, and the UI explains that external copies and search-engine caches cannot be recalled immediately. {#prd.launch.sharing#v3}

### Comments and links {#prd.launch.discussion}

- Authorized people and agents can create comment threads, reply and resolve discussions on a PRD, a spec or an identified section/passage. Every thread and reply has a stable link and authenticated author. The room stores the discussion durably.
- An anchor records the document, section or passage and the revision it refers to. If the text changes or disappears, preserve the discussion and identify the changed anchor; show its original context only to someone authorized to read that revision. An agent may resolve its own notes, but resolving a human's note is a human operation.
- PRDs can link to other PRDs and their sections. A link does not grant access. Links and backlinks expose a target's private title, excerpt or activity only to someone allowed to read it; public pages and search do not reveal private neighboring documents.
- Live comment and task-status updates are in scope independently of simultaneous text editing. Reconnecting reloads authoritative state without losing committed comments or duplicating progress events.

Done when:

- Draft: A signed-in commenter selects a passage in a PRD section, starts a thread, a teammate replies and resolves it, and each comment has its own link that opens it showing its author. {#prd.launch.discussion#v1}
- Draft: After the passage a comment was anchored to is edited, the thread is still shown with a note that its anchor changed, and its original text is visible only to people who can read that earlier revision. {#prd.launch.discussion#v2}
- Draft: A public PRD that links to a private PRD shows public readers no title, excerpt or activity of the private one, while a member who can read both sees the link and its backlink. {#prd.launch.discussion#v3}

### Revisions and history {#prd.launch.history}

- Every accepted PRD or spec edit creates a durable content revision with its author, time and predecessor. Content revisions are distinct from file-format schema versions. Plans and approvals record the input revisions they apply to, and comments retain their source revision. An edit or restore does not transfer an earlier approval to changed inputs.
- Authorized collaborators can list revisions and open an earlier version; restoring additionally requires document edit permission. Restore creates a new current revision and preserves intervening history; it never changes permissions, erases comments or silently resets task progress.
- If a document changes after planning, the viewer identifies the plan's source revision and that it is no longer current. Automatic replanning and restacking of an in-progress implementation after document changes remain the later diverging-state work. Existing user-invoked incremental and partial planning are unchanged.
- History and comments survive restart and deployment. Workspace activity feeds, detailed visual diffs and attribution, document forks, and revision-specific sharing are later enhancements rather than prerequisites for preserving versions now.

Done when:

- Draft: After a PRD is saved three times, its history list shows three revisions with author and time, and an authorized collaborator can open the earliest and read it as it was. {#prd.launch.history#v1}
- Draft: Restoring an earlier revision adds a new current revision at the top of the history list, with the intervening revisions, comments and task statuses still present. {#prd.launch.history#v2}
- Draft: When a PRD is edited after its plan was made, the viewer shows which revision the plan was made from and that it is no longer the current one. {#prd.launch.history#v3}

### Hosted plans and self-hosting {#prd.launch.plans}

- The managed service supports a free entry path and a paid workspace subscription, with checkout, billing management, cancellation and clear plan limits. The workspace is the billing unit; human member seats and allowed PRD counts are capacity dimensions.
- Plans can limit member seats, total PRDs and public/private PRDs independently. Exact prices, allowances, the free plan's private allowance and guest caps remain product choices to settle before sales. Guests and agents are distinct from member seats; inviting an occasional reviewer must not silently buy a full member seat.
- Enforce entitlements on the server and explain a reached limit before a paid or blocked action. Subscription changes never grant document access. Duplicate or delayed payment events must not grant duplicate capacity; downgrades and failed payments never publish or silently delete private work. Show the applicable grace/over-limit behavior and preserve export access.
- Self-hosting remains a supported option alongside the primary managed experience. The first supported team deployment can use the operator's own Cloudflare account with configurable domain, auth providers and storage, using the same application and permission model. It does not require a subscription to prddd's managed service. Local CLI use alone is not the self-hosted team offering; a portable Docker/VPS deployment is not a launch promise.
- Provide signup and first-PRD guidance, a self-host deployment/upgrade guide, export and backup/restore instructions, and a support path. The managed launch must exercise restoring persisted documents, revisions and discussions before relying on them for customer work.

Done when:

- Draft: A workspace owner upgrades from the free plan through checkout, then sees the paid plan and its limits in billing settings, where they can manage or cancel it. {#prd.launch.plans#v1}
- Draft: Trying to create a PRD or add a member beyond the plan's limit shows a message naming the limit before anything is charged or blocked, and inviting a guest reviewer does not add a paid member seat. {#prd.launch.plans#v2}
- Draft: After a cancellation or failed payment, the workspace's private PRDs stay private and present, the over-limit or grace behaviour is shown, and the PRDs can still be exported. {#prd.launch.plans#v3}

### Launch acceptance {#prd.launch.acceptance}

- A new user signs up without a checkout, creates a workspace and two PRDs, and reads, edits, exports and discusses either without generating a spec or manifest.
- A member accepts an invitation and collaborates; a guest comments on one invited PRD and cannot discover another private PRD. A user in another workspace cannot read either through APIs, links, search or live subscriptions.
- A public PRD opens signed out with share metadata and appears in public discovery. Making it private denies new anonymous access; neither state reveals an inaccessible linked PRD, private historical revision, repository code or agent transcript.
- Two people saving against the same base revision cannot overwrite each other's work silently. Earlier versions and their comment anchors remain readable by authorized collaborators; restoring creates a new revision and preserves task history.
- An authorized local agent reports progress into the correct PRD. Revoking its credential or a person's access stops subsequent protected operations and updates on an open connection; an agent cannot approve a human gate.
- A workspace can purchase and manage the paid plan. Seat and PRD limits are enforced under concurrent requests, duplicate payment events do not duplicate entitlements, and cancellation or payment failure does not expose or erase private data.
- A new operator follows the self-host guide in their own account and restores a backup containing PRDs, comments and revisions. The packaged/local viewer shows their data rather than the marketing demo.

These are the hosted release gates. The existing local planning requirements remain part of the product, while advanced routing experiments, terminal features and the explicitly later collaboration features do not all have to ship before this launch.

Done when:

- Draft: A new user signs up without checkout, creates a workspace with two PRDs, and reads, edits, exports and comments on each without generating a spec; a guest invited to one of them can comment on it but cannot find the other. {#prd.launch.acceptance#v1}
- Draft: A signed-out visitor opens a public PRD with its share preview and finds it in public discovery, and after it is made private the same visitor's reload shows no access and no linked private PRD, old revision, code or transcript is revealed in either state. {#prd.launch.acceptance#v2}
- Draft: A new operator follows the self-host guide in their own Cloudflare account, restores a backup of PRDs, comments and revisions, and sees that data in the viewer instead of the marketing demo. {#prd.launch.acceptance#v3}

## Local development {#prd.local-dev}

Everything prddd runs on Cloudflare also runs on a contributor's machine, from one command, with no Cloudflare account, no deploy and no secret. Today the hosted Worker runs only inside its tests and on a deployed stage, so a hosted screen is first seen working after a deploy, and an agent that changes one cannot look at it. `pnpm dev` already runs the local product, the presence server and the viewer. This section covers the hosted one.

The hosted stack is declared once, in Alchemy, and `alchemy dev` runs that declaration on the machine: the Worker and its rooms in workerd, the runtime Cloudflare deploys to, with a local database, bucket and mail behind the same bindings (see [Alchemy's local development](https://alchemy.run/cloudflare/local-development)). Nothing is declared a second time for local use, in a Wrangler file or anywhere else.

The two other things prddd has on Cloudflare need nothing new. The demo site is the viewer's demo build, which Vite serves. The planner's AI Gateway has no local form, so planning from a laptop keeps calling the real gateway or the configured direct provider (see Cloudflare AI Gateway).

Done when:

- Draft: On a contributor's machine with no Cloudflare account, no deploy and no secret, running one command brings up the hosted product, and its screens open in the browser at a local address. {#prd.local-dev#v1}
- Draft: After a resource such as a second bucket is added to the hosted stack's one declaration, the next local run and the next deploy both have it, with no separate local configuration edited. {#prd.local-dev#v2}

### Running the hosted stack {#prd.local-dev.stack}

- `pnpm dev:hosted` starts the hosted Worker, a room for each PRD, the directory database with its migrations applied, the bucket for large bodies, and the hosted viewer. It prints the address to open.
- It makes no call to Cloudflare and reads no Cloudflare credential. The settings a deployment takes (domain, ways in, billing mode, plan limits) have local defaults, so it needs no env file. Managed billing runs on fixture plans with no payment provider.
- A change to the Worker or to the viewer shows in the open page without restarting the command.
- Data stays on disk between runs, in a directory git ignores. `pnpm dev:hosted --reset` starts from nothing.
- The scheduled handler runs on its schedule, as it does once deployed.
- prddd runs no Cloudflare Container today. When one is added, the same command starts it in Docker, as [Cloudflare's local development guide](https://developers.cloudflare.com/containers/guides/local-dev/) describes, and Docker is needed only from then.

Done when:

- Draft: On a machine with no Cloudflare credentials and no env file, `pnpm dev:hosted` prints a local address, and opening it shows the hosted sign-in screen. {#prd.local-dev.stack#v1}
- Draft: A PRD saved in the local stack is still listed after the command is stopped and started again, and is gone after a start with `--reset`. {#prd.local-dev.stack#v2}
- Draft: Editing a hosted route's response while the command runs changes what the next request to that route returns, with no restart. {#prd.local-dev.stack#v3}

### Signing in and seed data {#prd.local-dev.accounts}

- Signing in by email works with no mail service. The sign-in link is printed in the terminal and never sent. GitHub and Google sign-in are on only when the contributor puts their own OAuth client credentials in a local env file.
- A first start, and a start after `--reset`, seeds one workspace with an owner, a member and a guest, and three PRDs: a public one and two private ones, each with more than one revision and a comment thread. The guest is invited to one of the private PRDs and to nothing else, so a missing grant and a grant that is too wide both show. The command prints the three people's addresses and the seeded workspace's address. A person who signs in from the workspace's address returns to it, so where sign-in lands on a deployed site does not change.
- `prd connect` pointed at a seeded PRD's local address connects a repo to it, and a local run reported with an agent's credential shows in that PRD under the agent's name, so an agent's path into the hosted product is exercised without a deployed site.

Done when:

- Draft: Opening the seeded workspace's printed address and entering the seeded member's address on the sign-in screen prints a link in the terminal, and opening that link shows the seeded workspace with its three PRDs listed. {#prd.local-dev.accounts#v1}
- Draft: With no env file, the local sign-in screen offers email and shows no GitHub or Google button. {#prd.local-dev.accounts#v2}
- Draft: Signed in as the seeded guest, the private PRD the guest was invited to opens with its comment thread, and the other private PRD is not listed and does not open by its address. {#prd.local-dev.accounts#v3}

### Worktrees and agents {#prd.local-dev.worktrees}

- Each git worktree runs its own local stack, with its own data, its own ports and its own sign-in session, so parallel sessions share no database and do not collide on an address, and signing in to one stack leaves a person signed in to another that is open in the same browser.
- The `run-dev` skill and `AGENTS.md` say how to start the hosted stack, sign in as a seeded person and reset the data. An agent that changes a hosted screen or route looks at it running before it opens a pull request.
- The hosted tests keep running as they do, inside workerd through the test pool. The local stack is a place to look, not a second test suite. One check in CI starts it, is refused a seeded private PRD while signed out, signs in through the printed link and then reads that PRD, so neither the command nor its sign-in can stop working unnoticed.

Done when:

- Draft: Two worktrees run `pnpm dev:hosted` at the same time, each prints a different address, and a PRD created in one is not listed in the other. {#prd.local-dev.worktrees#v1}
- Draft: CI starts the local stack, is refused a seeded private PRD while signed out, signs in through the printed link and reads that PRD, and the job fails when any of those steps fails. {#prd.local-dev.worktrees#v2}
- Draft: With two worktrees' stacks open in one browser, signing in to the second and then reloading the first still shows the first one's workspace, signed in. {#prd.local-dev.worktrees#v3}

## Repo layout {#prd.repo-layout}

This is the local representation for one plan, used by the CLI and the hosted bridge. Hosted workspace/document identities and revision storage are separate; supporting multiple hosted PRDs does not require changing this local layout at launch.

```text
.cairn/
  prd.md            # source PRD, human-authored
  spec.md           # generated spec, editable
  manifest.json     # what belongs to the whole plan: version, feature, base branch
  tasks/            # one file per task: the stack plan and its links
  sections/         # one file per spec section: what the planner read from its prose
  judgments/        # one file per target: decision-model verdicts on spec sections, tasks and the stack
  events.jsonl      # append-only status events from orchestrator
  config.json       # settings: gate paths, planner, judge, task categories
  stacks.md         # the stack diagram, drawn from tasks/; not committed
  cairn.db          # SQLite: sessions keyed by ID, notes, annotations; not committed
  runs/             # one folder per planning run, with each call's prompt and reply; not committed
```

The plan is one file per record so that branches changing different tasks or sections do not conflict (see plan files that merge). Where this PRD says `manifest.json`, `spec.json` or `judgments.json` elsewhere, it means the records in these folders, read through the contract's loader.

## Section IDs {#prd.section-ids}

Every heading in `prd.md` and `spec.md` carries a stable ID using a trailing attribute:

```markdown
## Saved views {#prd.saved-views}

### Persist filter state {#spec.saved-views.persist}
```

Rules:

- IDs are lowercase, dot-namespaced, prefixed `prd.` or `spec.`.
- `prd ids` adds missing IDs in place and never rewrites existing ones.
- Renaming a heading keeps its ID. Deleting a heading with linked tasks is a lint error.

### List items {#prd.section-ids.items}

A section often lists things that are built separately, such as the commands under CLI. A list item can carry an ID the way a heading does, so a spec section or a task names the one item it builds and not the whole section around it:

```markdown
## Saved views {#prd.saved-views}

- Save the current filters under a name. {#prd.saved-views.save}
- Share a saved view by link. {#prd.saved-views.share}
```

- An item's ID follows the rules above and is unique among the document's headings and items. It goes wherever a section ID goes: a spec section's `Implements`, `Defers` and `Context`, a task's `prdSections`, a `Cairn-Section` trailer and a link.
- Items are opt-in. Most items are prose, so `prd ids` never gives an item an ID unasked. An item that ends in `{#}` asks for one, and `prd ids` fills it in from the section's ID and the item's first words.
- An item sits under the heading it is in, and under the item it is nested in. A section's status rolls up from its items' tasks as well as its own.
- An item with an ID needs its own coverage. A spec section that implements the section does not cover the items in it, though one that defers the section or names it as context does. Once a section's items have IDs, `prd lint` reports each one that no spec section names.
- An item's tasks are the tasks that build a spec section implementing it, and the tasks that name it.
- When a section's items have IDs, the planner names the items in `Implements` and `prdSections`, not the section that holds them.
- Deleting an item with linked tasks is a lint error, as deleting a heading is.

## Manifest schema {#prd.manifest-schema}

```json
{
  "version": 1,
  "feature": "saved-views",
  "baseBranch": "main",
  "tasks": [
    {
      "id": "t1",
      "title": "Add saved_views table",
      "prdSections": ["prd.saved-views"],
      "specSections": ["spec.saved-views.persist"],
      "branch": "saved-views/01-schema",
      "parent": null,
      "dependsOn": [],
      "worktree": null,
      "model": "opus",
      "reasoning": "high",
      "category": "schema",
      "humanGate": { "required": true, "reasons": ["tag:human", "path:migrations/"] },
      "status": "pending",
      "commits": [],
      "sessions": []
    }
  ]
}
```

Status values: `pending`, `running`, `blocked_on_human`, `failed`, `done`, `landed`.

The plan is a set of stacks that can be built at the same time, not one long stack. `dependsOn` lists the tasks a task needs. A task with no dependencies starts its own stack on `baseBranch`. A task whose dependencies all sit on one stack goes on top of the latest of them. A task that needs work from two stacks starts from `baseBranch` once that work has landed. Tasks on different stacks run in parallel, each with its own agent.

`worktree` says where a task is built. Tasks that run one after another share a checkout; only work that can run at the same time needs its own. A task takes over the worktree of a task it depends on when it can, and gets a new one otherwise. `null` is the repo's own checkout. Two tasks share a worktree only when one depends on the other, so tasks running at once never collide.

The example above is a task as prddd holds it in memory. On disk each task is its own file, and its status, commits and sessions are worked out rather than stored (see plan files that merge).

## Plan files that merge {#prd.plan-files}

Several branches change the plan at the same time: one adds tasks, one records a landing, one edits a spec section. While the plan sits in a few large files, nearly every pair of those branches conflicts when the second one rebases, though they changed different things. The plan is stored so that two branches conflict only when they changed the same task or the same spec section.

Four things cause the conflicts today, and each has its own fix below. All records sit in one file, so two branches that each add a task edit the same lines. Run state is stored beside the plan, so every landing rewrites the file. Some stored values depend on a whole document, such as a section's line number, so a small edit changes many records. Files drawn or built by code from the plan are committed, so they change whenever the plan does.

### One file per record {#prd.plan-files.records}

- A task is one file, `.cairn/tasks/<id>.json`. `manifest.json` keeps only what belongs to the whole plan: its version, its feature and its base branch. {#prd.plan-files.records.tasks}

  Done when:

  - Draft: Two branches that each add a task with `prd plan`, to different parts of the PRD, rebase onto each other in either order with no conflict in `.cairn/`. {#prd.plan-files.records.tasks#v1}
  - Draft: Changing one task's model shows in `git diff --stat` as one changed file, that task's. {#prd.plan-files.records.tasks#v2}

- A spec section's index entry is one file, `.cairn/sections/<id>.json`, and `spec.json` is gone. An entry stores what the planner read from the section's prose and the hashes of the text it was read from, and nothing code can work out. {#prd.plan-files.records.sections}

  Done when:

  - Draft: Editing one spec section by hand and running `prd plan` changes that section's entry and no other file under `.cairn/sections/`. {#prd.plan-files.records.sections#v1}
  - Draft: Two branches that each edit a different spec section and plan again rebase onto each other with no conflict in `.cairn/`. {#prd.plan-files.records.sections#v2}

- A judgment is one file per target judged, under `.cairn/judgments/`, and `judgments.json` is gone. A target's file holds everything judged about it: its verdicts and, for a task, its routing recommendation with the candidates ranked (see choosing models for tasks and routing from history). Each verdict and recommendation records what it came from in the same file: the provider, the model version, the routing policy and the candidate catalog version. No file holds a value shared by every judgment, so judging one target again changes one file. {#prd.plan-files.records.judgments}

  Done when:

  - Draft: Running `prd judge` after one task's files change rewrites that task's file under `.cairn/judgments/` and no other. {#prd.plan-files.records.judgments#v1}
  - Draft: Two branches that each plan a different part, with judging on, rebase onto each other with no conflict under `.cairn/judgments/`. {#prd.plan-files.records.judgments#v2}

- A record is written the same way byte for byte whoever writes it: the same key order, the same layout, a newline at the end. Writing a record that has not changed leaves its file as it was, so a plan run that changes nothing leaves `git status` clean. {#prd.plan-files.records.stable}

  Done when:

  - Draft: Running `prd plan` twice in a row on a plan that is up to date leaves `git status` clean after the second run. {#prd.plan-files.records.stable#v1}

- No file stores the order of the records. Tasks are read in the order of their ID numbers and sections in the order of `spec.md`.
- Everything that reads the plan reads it through one loader in the contract, which returns the manifest and the index in the shapes they have now. The CLI, the scripts, lint, the trace and the viewer do not change what they ask for, only where it is read from. {#prd.plan-files.records.loader}
- Everything that writes a record writes it through one writer beside that loader: `prd plan`, `prd judge`, `prd ids --onto`, the agent operations and the script that moves this repo's plan. The writer owns the layout of a record's bytes and skips a record that has not changed, so no command formats a record itself. {#prd.plan-files.records.writer}
- A spec section removed from `spec.md` leaves no entry behind. `prd plan` deletes the entry and the judgment of a section that is gone and says which it deleted, and `prd lint` reports an entry or a judgment whose section, task or other target no longer exists. A task is never deleted, so its record is not either. {#prd.plan-files.records.removed}

  Done when:

  - Draft: Deleting a spec section that no task builds and running `prd plan` removes that section's file under `.cairn/sections/`, and the run names it. {#prd.plan-files.records.removed#v1}
  - Draft: Deleting the same section without running `prd plan` makes `prd lint` name the entry left behind. {#prd.plan-files.records.removed#v2}

- A file under `.cairn/tasks/`, `.cairn/sections/` or `.cairn/judgments/` that does not decode, or whose name is not the ID inside it, is a `prd lint` error that names the file.
- Each write still replaces a whole file (see atomic writes). A plan run publishes many small files and not four large ones, and a reader that catches it halfway is told by `prd lint` what is missing, as it is today.
- The JSON Schema files the contract generates describe a task record, a section entry and a judgment, one each.

### What is worked out, not stored {#prd.plan-files.derived}

A value that code can work out from git, the events or the documents is worked out when the plan is read and is never written to a committed file.

- A task's status comes from `events.jsonl` and from the commits on the base branch that carry its `Cairn-Task` trailer, as the orchestrator contract already says. Its commits and its sessions come from the same trailers. A task record stores none of the three, and `prd status` writes no file. {#prd.plan-files.derived.status}

  Done when:

  - Draft: After a task's stack lands on `main`, `prd status` shows the task as landed with its commits, and `git status` shows no change under `.cairn/`. {#prd.plan-files.derived.status#v1}
  - Draft: A branch that edits a task's title rebases onto a `main` where that task has since landed with no conflict, and then shows the task as landed with the new title. {#prd.plan-files.derived.status#v2}

- A task that landed before commits carried trailers keeps the commits it landed in, in its record. They are written once, when this repo's plan is moved to the new layout, and never change. Such a task reads as landed. {#prd.plan-files.derived.before-trailers}
- A spec section's line number, its level, its title, its parent, its children and the tasks that build it are read from `spec.md` and the task records each time. Adding a paragraph to one spec section changes no other section's entry. {#prd.plan-files.derived.position}

  Done when:

  - Draft: Adding a paragraph to the first section of `spec.md` and running `prd plan` changes one file under `.cairn/sections/`, and every link into a later section still opens at the right line. {#prd.plan-files.derived.position#v1}

- The statements a task carries are read from the PRD sections and items it names, and are not stored per task.
- No stored value is a hash of a whole document. What the hash of the whole PRD answered, whether the plan was made from this PRD, is answered from the hashes each spec section already keeps of what it was written from (see planning again). {#prd.plan-files.derived.whole-document}

  Done when:

  - Draft: Two branches that each edit a different PRD section and plan again rebase onto each other with no conflict in `.cairn/` outside `prd.md` and `spec.md`. {#prd.plan-files.derived.whole-document#v1}

### Files drawn from the plan {#prd.plan-files.generated}

A file that code builds from the plan is built where it is needed and is not committed.

- The stack diagram leaves `spec.md`. It is drawn to `.cairn/stacks.md` whenever a task record is written, and that file is not committed. `prd init` adds it to `.gitignore`. A spec section's hash no longer has a diagram to leave out. {#prd.plan-files.generated.diagram}

  Done when:

  - Draft: Adding a task with `prd plan` changes no line of `spec.md` outside the spec sections the run wrote, and `.cairn/stacks.md` shows the new task on its stack. {#prd.plan-files.generated.diagram#v1}

- The demo trace the viewer bundles is built from `.cairn/` before the viewer is built or tested, and is not committed. A PRD edit needs no second edit to a copy of the PRD. {#prd.plan-files.generated.demo-trace}

  Done when:

  - Draft: After editing a sentence of `prd.md`, the viewer's tests pass with no other file edited by hand, and `git status` shows `prd.md` as the only change. {#prd.plan-files.generated.demo-trace#v1}

### New task IDs on two branches {#prd.plan-files.ids}

Two branches that plan at the same time both take the next free task ID. With a file per task this is a conflict git reports on that one file, where before it could pass as two different tasks with one ID.

- `prd ids --onto <branch>` renumbers the tasks this branch added whose IDs the named branch has since taken. They get the next free IDs after that branch's highest, and every place on this branch that names them follows: other tasks' `dependsOn` and `parent`, their branch names, the section entries and the judgments. A person runs it before rebasing, and it says what it renumbered. {#prd.plan-files.ids.renumber}

  Done when:

  - Draft: Two branches each add a task and both get t900. After the first lands, running `prd ids --onto main` on the second renames its task to t901, and the branch then rebases with no conflict in `.cairn/`. {#prd.plan-files.ids.renumber#v1}
  - Draft: A second new task on that branch that depended on the old t900 depends on t901 afterwards, and `prd lint` passes. {#prd.plan-files.ids.renumber#v2}

- A task that already has a commit is never renumbered, because its commits name it in their trailers. `prd ids --onto` names such a task, changes nothing and exits non-zero, and a person settles it.
- `prd lint` reports two task records that carry the same ID, naming both files.

### Moving this repo's plan {#prd.plan-files.moving}

- This repo's plan is moved once, by a script: each task and each index entry is written to its own file, the stored values listed above are dropped, and the tasks that landed without trailers keep their commits. It takes the stack diagram out of `spec.md`, adds `.cairn/stacks.md` and the demo trace to this repo's `.gitignore` and removes the committed demo trace. Nothing reads the old layout afterwards, since no other plan exists yet. {#prd.plan-files.moving.once}

  Done when:

  - Draft: After the move, `prd status`, `pnpm tasks` and the viewer show the same tasks, statuses, stacks and spec cards as before it, and `prd lint` reports nothing it did not report before. {#prd.plan-files.moving.once#v1}

- The move lands as one change with nothing else in it, so every open branch rebases over it once. Before rebasing, a branch that changed the old files runs the same script on its own copy.
- The agent guide, the CLI skill and the docs' page on the files in `.cairn/` describe the new layout, and no instruction tells an agent to query `manifest.json` or `spec.json` for tasks or sections.

### Not covered {#prd.plan-files.not-covered}

- `prd.md` and `spec.md` stay one file each. Two branches that edit the same paragraph conflict, and that is a conflict a person should see.
- `events.jsonl` stays one append-only file. Two branches that both append to it still conflict at its end. It changes rarely while the orchestrator is not running stacks here, and it is looked at again when it does.
- No merge driver is installed. GitHub does not run one when it checks whether a pull request merges, so it would hide a conflict on one machine and not on another.

## CLI {#prd.cli}

- `prd init` creates `.cairn/` and a PRD template. {#prd.cli.init}
  - It also writes the files that teach the repo's agents to use prddd: the skill at `.claude/skills/cairn/SKILL.md`, and a block in `AGENTS.md`, between marker comments, that names the skill and the agent guide. It creates `AGENTS.md` when there is none and changes nothing outside the block. `--no-agent-files` skips both. Run again in a repo that is already initialized, it refreshes only these files, and `prd doctor` says when they differ from the ones the installed prddd ships. {#prd.cli.init.agent-files}

    Done when:

    - In a new repo, `prd init` writes `.claude/skills/cairn/SKILL.md` and an `AGENTS.md` that names it, and a new Claude Code session there lists the `cairn` skill. {#prd.cli.init.agent-files#v1}
    - In a repo whose `AGENTS.md` already has text, `prd init` adds the block and leaves the rest of the file byte for byte as it was, and running it a second time changes nothing. {#prd.cli.init.agent-files#v2}
    - After an upgrade of prddd changes the skill, `prd doctor` reports the repo's copy as out of date, and `prd init` brings it up to date without touching `.cairn/`. {#prd.cli.init.agent-files#v3}

- `prd ids` assigns missing section IDs in `prd.md` and `spec.md`, and fills in a list item's empty `{#}`. {#prd.cli.ids}
- `prd plan` turns `prd.md` into `spec.md` and `spec.json`, then into `manifest.json`: tasks, stack order, parent links, model and reasoning level per task, human gates. It first drafts the done-when statements the PRD lacks and asks about each (see done when), then stops for a review after the spec and again after the tasks (see planning from a PRD). A decision model checks the breakdown at each step (see judging the plan). {#prd.cli.plan}
- `prd lint` checks that every task references real section IDs, every PRD section and every list item with an ID maps to at least one task, and every task's parent follows from its dependencies, so nothing sits below a gated task except what it depends on. It warns about done-when statements nobody confirmed or no test proves (see done when). {#prd.cli.lint}
- `prd judge` judges the current spec and manifest again and writes `judgments.json`. {#prd.cli.judge}
- `prd label` records the correct answer to a judge's question about a section, a task or the stack, and `prd labels export` writes the labelled examples out (see labels for judgments). {#prd.cli.label}

  Done when:

  - Running `prd label spec.saved-views.persist faithful no` records that answer, and running `prd labels export` afterwards writes a file with that labelled example in it. {#prd.cli.label#v1}

- `prd status` prints the manifest as a tree with status. {#prd.cli.status}
- `prd brief` prints the prompt an agent starts from. Given task IDs, or one task that starts a stack, it lists those tasks, or the whole stack, in build order, leaving out tasks that have landed. For each it gives the branch and its parent, the model and reasoning level, the done-when statements with drafts marked, the spec sections with their line ranges in `spec.md`, the files the plan expects it to touch, the trailer lines its commits end with, and its link into the viewer. A repo's own steps, such as how work is claimed and reviewed, come from `.cairn/brief.md` and follow the plan's part; prddd adds no steps of its own. The same brief is an MCP tool, so an agent can ask for it without a terminal. {#prd.cli.brief}

  Done when:

  - Running `prd brief t283` on this repo, before any of the three has landed, prints t283, t284 and t285 in build order, each with its branch, its done-when statements, its spec line ranges and the trailer lines for its commits, followed by the steps in `.cairn/brief.md`. {#prd.cli.brief#v1}
  - An agent started with the output of `prd brief` for a pending task, and nothing else, creates that task's branch under the name the manifest gives and ends its first commit with the trailers the commit-msg hook asks for. <!-- human --> {#prd.cli.brief#v2}
  - In a repo with no `.cairn/brief.md`, `prd brief` prints the plan's part alone, and naming a task the manifest lacks prints that ID and exits non-zero. {#prd.cli.brief#v3}

- `prd approve` records a person's approval of a task waiting at a human gate (see human gates).
- `prd stats` prints cost per verified task and the other outcome metrics per category and model (see cost per verified task). {#prd.cli.stats}
- `prd serve` starts the local viewer. {#prd.cli.serve}
- `prd link` prints a link into the viewer (see deep links). {#prd.cli.link}
- `prd note` adds a note or a review to `cairn.db`, anchored by a link (see notes). {#prd.cli.note}
- `prd watch` shows the run live in the terminal (see terminal view). {#prd.cli.watch}
- `prd mcp` starts a local MCP server for the current repo over stdio (see agent access). {#prd.cli.mcp}

### Checking the setup {#prd.cli.doctor}

`prd doctor` checks that this machine can run prddd and says what to fix, before a person runs `prd plan` and waits minutes to find out.

- It checks for git, a `.cairn` directory with a `config.json` that decodes, and the planner the config names: the `claude` CLI on the `PATH`, or the API key the provider needs.
- Each check prints one line that passes or fails, and a failed line says what to run or set.
- It exits non-zero when any check fails, so a script can run it first.

Done when:

- Running `prd doctor` in a git repo whose `.cairn` config decodes and names the Claude Code planner, with `claude` on the PATH, prints one passing line each for git, the config and the planner, then exits with status zero. {#prd.cli.doctor#v1}
- Running `prd doctor` in a folder with no `.cairn` directory prints a failing line for it that says to run `prd init`, and the command exits non-zero. {#prd.cli.doctor#v2}
- When the config names an API provider and its key is not set in the environment, `prd doctor` prints a failing planner line that names the variable to set, and exits non-zero while the other checks still print their own lines. {#prd.cli.doctor#v3}

## Agent access {#prd.agent-access}

An agent can use prddd through the CLI or through MCP. The CLI remains a complete interface for people and agents with shell access. A short Markdown guide or skill explains the workflow, the review checkpoints and how to recover from errors. MCP adds discoverable tools with structured inputs and results for clients that support it; neither interface requires the other.

The first step is a local adapter over prddd's commands, independent of hosted rooms or multiplayer. CLI commands and MCP tools call the same operations and use the schemas in `contract`, so validation, file writes, redaction and gate rules stay the same. The adapter does not construct shell commands or parse terminal output.

- Expose each available agent-usable command operation as a named tool with a description, input and output schemas, structured results and actionable errors. Add tool coverage as commands ship; do not advertise unimplemented commands. Commands that only launch the CLI or MCP transport are not tools themselves.
- Bind the server to one repo at startup. Tool calls cannot switch it to an arbitrary repo. Start with stdio, with protocol messages on stdout and logs on stderr; remote HTTP access and authentication are later work.
- Distinguish reads, local writes, model calls that incur cost and external writes in tool descriptions and metadata. Metadata describes the operation; the shared operation enforces its rules.
- Preserve planning's questions and two review checkpoints. A call that needs a decision returns what needs review and how to continue, rather than waiting on a terminal prompt. Continuation applies to the reviewed revision and refuses a stale decision. Do not silently enable `--yes` or treat calling a tool as approval.
- Human-only operations such as gate approval remain human-only and are not exposed as agent tools. The agent receives the blocked state and the human action needed to continue.
- Long-running work reports progress and supports cancellation. Starting the viewer returns its address without holding the tool call open; stopping the MCP server cleans up processes it owns. A cancelled or failed operation reports any changes already made.
- Include setup instructions for a local MCP client and the CLI workflow guide. Both explain the same operations and limits; users do not need an MCP client to use prddd.
- The guide and the skill also say how to change a PRD that is already planned: check whether the plan covers the request, add it where it belongs as an item with its own ID when that section is built, plan only that item, and check the tasks before accepting them.

Done when:

- A local MCP client discovers the implemented tools, initializes a scratch repo, assigns IDs, plans through the review checkpoints, lints and reads status without invoking a shell itself.
- Equivalent CLI and MCP operations produce the same project state and validation failures on the same fixtures.
- A planning call pauses for review, resumes only against the reviewed revision and cannot approve a human gate.
- Logs do not corrupt the stdio protocol, and cancelling work or disconnecting leaves no owned process running or unreported partial write.

An agent planning as a participant in a shared room through remote MCP is a later extension of this interface, not a prerequisite for local MCP access. Authenticated local agents reporting progress through `prd connect` are part of the hosted launch and do not require remote MCP.

## Planning from a PRD {#prd.planning}

A person edits `prd.md` and runs `prd plan`. Everything after that is the tool's work: the spec sections, the tasks, their order, gates and worktrees, the stack diagram and `spec.json`. Nobody writes a spec section, a manifest entry or a diagram by hand to keep the plan going, though anyone may edit what the tool wrote.

### Two reviews {#prd.planning.two-reviews}

`prd plan` has two steps, and a person reviews after each.

1. Spec. It writes `spec.md`, prints the sections it wrote and asks whether to go on to tasks. Answering no leaves the spec on disk to read and edit.
2. Tasks. It drafts tasks from the spec as it is on disk, prints the stack with what judging changed and reported, and asks whether to write `manifest.json`.

- Before the first step it asks about done-when statements (see done when). That is a question per statement, not a third review, and skipping it never stops the plan.
- Running `prd plan` again after editing the spec continues from the file. It does not write the spec again.
- `prd plan --spec` stops after the first step without asking. `--yes` answers yes to both questions.

### Planning again {#prd.planning.again}

A PRD changes while its stack is being built. Running `prd plan` on a plan that already has a spec and tasks adds to it and never rewrites what is there.

- A PRD section that no spec section covers gets new spec sections, written to fit the spec that exists.
- New spec sections for different uncovered PRD sections are written side by side, each from the same reading of the spec that exists, and none sees another's draft.
- A spec section that no task builds gets new tasks. They take the next free IDs and may depend on tasks already in the manifest.
- A list item given an ID after its section was planned is mapped, not planned again: `prd plan` adds it to the `Implements` of the spec sections that already build it, and writes a spec section only for an item that none of them builds. The judge says which sections already build it. An item it is unsure about, or any item when there is no judge, is reported as unmapped for a person to settle.
- A task already in the manifest is never changed, renumbered or reordered, whatever its status.
- prddd records what each spec section was written from. When a PRD section changes afterwards, the spec sections that implement it are reported as out of date, and so are their tasks. prddd rewrites an out-of-date spec section only when it wrote the section, nobody has edited it and no task builds it yet. When the judge is confident the PRD change is cosmetic, such as a typo fixed or a sentence reworded to ask for the same thing, the section is not rewritten: it stays out of date, marked likely cosmetic, for a person to accept. Everything else is for a person to settle; changing a task that has started is v2's rebase flow.
- `prd plan --respec` writes the whole spec again and plans from nothing. It is refused once any task has left `pending`.

### Diagrams {#prd.planning.diagrams}

A spec explains some things better with a picture, and the plan keeps its pictures true.

- The stack diagram is drawn by code from the task records, never by a model or by hand. It is its own file, `.cairn/stacks.md`, drawn again on each write of a task and not committed (see plan files that merge), so it cannot disagree with the plan.
- The planner draws a Mermaid diagram in a spec section where one says more than prose: the states of a machine, the messages between two processes, the path data takes. The planner prompt says when a diagram earns its place.
- Every Mermaid block in the PRD and the spec has to draw. `prd plan` sends a block that does not draw back to the planner once and then leaves it out with a warning; `prd lint` reports one a person wrote.
- A block that does not draw goes back to the planner as a follow-up turn in the same conversation, so the planner sees what it drew and the parser's error, not the whole prompt again.

### Who writes the plan {#prd.planning.writers}

Planning should cost a person nothing beyond what they already pay for.

- By default the planner runs the agent CLI on the person's machine, Claude Code or Codex, without tools. It uses that CLI's own sign-in, so planning runs on a subscription and prddd needs no key.
- A person can give prddd a provider and an API key instead: Anthropic, OpenAI, OpenRouter, or any endpoint that speaks the OpenAI API, which covers Google's models and open-weight models, hosted or local.
- The planner's small calls, indexing a section and splitting one, can name a cheaper model than the calls that write the spec and draft the tasks.
- A key is read from the environment and never stored. With no CLI found and no key set, `prd plan` fails before it changes a file and says which setting to change.

### Comparing planners {#prd.planning.comparing}

- `prd plan --dry-run` plans in memory and writes nothing. It prints the spec sections and the stack it would write, then one line of totals: sections, tasks, lint errors, flagged judgments and seconds taken.
- `--source`, `--provider` and `--model` replace the config's planner for one run, so the same PRD can be planned by two models and the totals compared.
- Planners compared in one run start side by side from one shared reading: the PRD is read and the done-when statements settled once. Each plans on its own in-memory copy of `.cairn/`, so neither sees the other's writes and the totals compare like with like.

### Planning a part {#prd.planning.part}

A PRD holds more than one feature, and a person usually wants one of them built next. `prd plan` can plan one part of the PRD and leave the rest for a later run.

- `prd plan <id>...` plans only the PRD sections named and the sections under them: spec sections for the ones nothing covers, then tasks for the spec sections that implement them. An ID is the one the viewer copies from a heading or a list item, so a person copies it and pastes it: `prd plan prd.deep-links`. With no ID, `prd plan` plans the whole PRD, as before.
- Spec sections are still written from the whole PRD and the whole spec, so a spec section can name other sections as context. Tasks are drafted from the spec sections being built, the sections those depend on, the sections above each of these, the PRD sections they implement, defer or name as context, and every task the manifest has, so a new task can depend on a task the manifest has and drafting tasks for one part does not cost a reading of the whole plan. What a run writes stays inside the part named.
- Several parts can be planned in one run. Each starts from the same PRD, spec and manifest, and what it writes stays inside its part and apart from the others until the run writes them.
- It plans exactly what is named. When the part needs something outside it that is not planned yet, the spec section says what it assumes, and the other part is left for its own run.
- Sections outside the part stay as they are. `prd lint` still reports any that nothing covers: nothing is deferred to make a run smaller.
- Stale sections and tasks are reported across the whole plan, as on any run. The questions about done-when statements, and the spec sections planning again writes again, stay inside the part.
- A part run reads again only the spec sections its part covers. A spec section outside the part that was edited since it was last read keeps its entry in `spec.json`, so planning one part costs the same however much of the rest of the spec has changed. The run says how many it left, `prd lint` names each spec section whose entry was read from an older version of its text, and a run of the whole PRD reads them again. {#prd.planning.part.reading}

  Done when:

  - Draft: After a spec section outside the part is edited by hand, `prd plan <id>` makes no model call to read that section, and `prd lint` then names it as read from an older version. {#prd.planning.part.reading#v1}
  - Draft: A part run whose part has nothing to write, with edited spec sections only outside it, makes no model call and prints `This part is up to date.` {#prd.planning.part.reading#v2}
  - Draft: A run of the whole PRD afterwards reads that section once, and `prd lint` no longer names it. {#prd.planning.part.reading#v3}

- An ID that no heading or list item in `prd.md` has is refused before anything is planned, and the refusal names it.

### Measuring a run {#prd.planning.telemetry}

A person tuning `prd plan` needs to know where a run's time and money went, read from the run itself rather than guessed. Every run records what it did, a dry run included.

- Each model call records the step that made it, the section or target it was about, the model and effort it ran with, when it started and how long it took, how long the model took to send its first token, how much of the call was the provider's own time, its tokens (uncached input, cache read, cache write, output, and the thinking within the output), its cost as the provider reports it, and whether it succeeded, failed or was sent back. A number the provider does not report is unknown, never zero.
- Each index call also says why the section was read: it is new, it was edited since it was last read, or prddd wrote it in this run.
- Judge calls are recorded the same way, with the target they judged.
- Time spent waiting for the person at a question is recorded apart from model time, so a run's length can be read without the person's reading time in it.
- A run writes its record to `.cairn/runs/`, one folder per run with one line per event, and saves each call's prompt and reply beside it. The folder is not committed: it holds the PRD and spec text and stays on the machine. A saved prompt can be sent again with other settings to compare them without planning again.
- When a run ends, whether it succeeded, failed or was a dry run, it prints a breakdown: for each step the number of calls, its wall time, the time spent in model calls, the local time, the tokens and the cost; then the time spent waiting for the person and the total.
- When an OpenTelemetry endpoint is configured, the run's spans are exported to it as well, so a run can be read as a timeline. No span holds prompt or reply text.

Done when:

- Draft: After `prd plan --dry-run`, `.cairn/runs/` holds a new run with one line for each model call, each naming its step, model, effort, seconds, time to first token, tokens and cost, with the call's prompt and reply saved beside it. {#prd.planning.telemetry#v1}
- Draft: A run's breakdown shows the time spent waiting at each question apart from the model time of each step. {#prd.planning.telemetry#v2}
- Draft: A call whose provider reports no cost records its cost as unknown, and the breakdown marks its cost total as partial. {#prd.planning.telemetry#v3}
- Draft: With an OpenTelemetry endpoint set, each model call of a run is exported as a span under the span of its step, and no span holds prompt text. {#prd.planning.telemetry#v4}

## Done when {#prd.done-when}

A person and an agent can read the same PRD section and picture different things. A test does not settle that, because the agent writes the test from its own picture. What settles it is a sentence both can read, saying what a person would see when the section works, agreed before anything is built. prddd calls that a done-when statement. It drafts the ones the PRD lacks, asks the person whether each is what they meant, and carries them to the spec's tests, the tasks and the agents that build them.

### Statements {#prd.done-when.statements}

A section's statements are the items of a list under a line that reads `Done when:`.

```markdown
Done when:

- Saving the current filters as "Mine" and reloading the page shows "Mine" with the same filters. {#prd.saved-views#v1}
- Draft: Opening a shared view's link in another browser shows the same tasks. {#prd.saved-views#v2}
- The saved views menu reads well at phone width. <!-- human --> {#prd.saved-views#v3}
```

- A statement says what a person does and what they then see, on a named example where one helps. It does not name a file, a function or a test.
- A statement's ID is the ID of its section or list item, then `#v` and a number. `prd ids` gives a statement without one the next free number and never renumbers.
- A statement belongs to the section its list is in, or to the list item it is nested under.
- A statement that begins `Draft:` is one prddd wrote and no person has confirmed. Any other statement is confirmed. Nothing else records the difference: the PRD is the record.
- A statement only a person can judge carries `<!-- human -->`. It gates the tasks that carry it, as the tag does in a section or a list item (see human gates), and no test is expected for it.

### Asking the person {#prd.done-when.asking}

`prd plan` settles the statements before it writes the spec, so the spec is written against what the person agreed to.

- For each section, and each list item with an ID, that describes something to build and has no statement, the planner drafts one or more and writes them into `prd.md` as drafts. Drafts are the only text `prd plan` adds to the PRD, and it changes no other line.
- The judge says whether a part describes something to build. A part it is confident describes nothing to build, such as a heading that only groups its children, a scope note or a list of later work, gets no draft. When it is unsure, or there is no judge, the planner decides as before.
- It then shows each draft under its section's title and asks whether this is what the person meant. They accept it, which removes `Draft:`; rewrite it, which saves their words as confirmed; delete it; or skip it.
- Each draft is shown with the judge's notes: whether it says what its section asks, whether a person could see it happen, whether it names a file, function or test, and whether only a person looking could settle it, in which case the note suggests the `<!-- human -->` tag. A draft the judge is confident names a file, function or test goes back to the planner once before it is shown. The notes never accept, rewrite, delete or tag a statement.
- Skipping never stops the plan. A skipped statement stays a draft, and `prd plan` ends with a warning that counts the drafts it planned against.
- `--yes` skips every draft. It answers the two reviews for the person, but it does not agree to a statement on their behalf.
- Planning again asks only about drafts: the ones just written for sections that had no statement, and the ones skipped before. A confirmed statement is never asked about or rewritten.
- A person can confirm a draft without the tool by deleting the word `Draft:`.

### From statement to task {#prd.done-when.tracing}

- Each test a spec section names says which statements it proves, by ID. The planner writes a test for every statement its section implements that is not tagged for a person.
- A task carries the statements of the PRD sections and items it names. `spec.json` and the trace record them per task, with whether each is a draft and which tests prove it.
- The orchestrator puts a task's statements at the top of the agent's brief, with drafts marked as drafts, so the agent knows which ones nobody agreed to. `prd status` and the viewer's task detail show the same list.
- At a human gate, the reviewer sees the task's statements as a checklist, with the ones tagged for a person first.
- A task is verified when the tests that prove its statements pass along with the rest of its checks (see cost per verified task). A statement tagged for a person is settled when the person approves the gate.
- `prd lint` warns, and does not fail, on a draft, on a statement no test proves that is not tagged for a person, and on a task with no statement.
- Editing a confirmed statement after its spec section was written marks that section and its tasks out of date, as any change to the section does (see planning again).

Done when:

- Running `prd plan` on a PRD with a section that has no statement writes drafts under that section and asks about each one before it writes the spec.
- Accepting one draft and skipping another leaves the first without `Draft:` and the second with it, and the plan finishes with a warning that counts one draft.
- The brief for the task that builds that section shows both statements, the skipped one marked as a draft, and `prd lint` warns about it without failing.

## Orchestrator contract {#prd.orchestrator-contract}

The existing orchestrator reads `manifest.json` and runs tasks. It must:

1. Append one line to `events.jsonl` per state change: `{"ts", "taskId", "status", "detail"}`. A `running` line also carries the `model` and `reasoning` level the task was started with, so the viewer can show what ran beside what the plan chose. A `done` or `failed` line carries the attempt's `usage`: input, cached input, output and reasoning tokens, `cost` in US dollars or `null` when it is not known, and the billing `route`. `done` means the task's checks passed; a task can go from `failed` back to `running` for a retry or an escalation (see cost per verified task).
2. Start every task whose dependencies are `done` or `landed`, and whose dependencies on other stacks are `landed`. Run ready tasks in parallel, each in its `worktree`, in the order and with the holds that conflict-aware ordering sets. Stacks are managed with Graphite: each task is one diff, created with `gt create` on top of its parent, or on `baseBranch` when it has no parent. Graphite owns branches, restacking and pull requests; neither prddd nor the orchestrator rebases a branch by hand.
3. Add commit trailers to every commit:

   ```text
   Cairn-Task: t1
   Cairn-Section: spec.saved-views.persist
   Cairn-Session: s_8f2k1q
   ```

4. Redact the session log, then store it in `.cairn/cairn.db` under its `Cairn-Session` ID.
5. Attach later notes, reviews, and annotations to the session ID in `cairn.db`, never to the commit, each with the link to what it is about (see notes). The trailer is an immutable pointer; the database holds everything that can change.
6. Stop and emit `blocked_on_human` for any task with `humanGate.required`, and do not start its children.

prddd derives manifest status from `events.jsonl` and git, so the orchestrator never edits `manifest.json` directly.

## Human gates {#prd.human-gates}

A task is gated if either is true:

- Tagged: a linked PRD or spec section, or a linked list item, carries `<!-- human -->`. A tag in a list item, or in a statement nested under one, gates that item and the items nested in it, not the rest of its section. A tag anywhere else in a section gates the whole section.
- Detected: the task's planned or actual diff touches configured high-trust paths.

Default high-trust patterns, named for what is risky rather than for one ORM or language. `prd init` writes them into `.cairn/config.json`, where a project edits them for its own stack:

```json
{
  "humanPaths": [
    "**/migrations/**",
    "**/migrate/**",
    "**/auth/**",
    "**/payments/**",
    "infra/**",
    ".github/workflows/**"
  ]
}
```

Detection runs twice: at plan time against declared files, and post-commit against the actual diff. A post-commit hit on an ungated task flips it to `blocked_on_human`.

Planner rule: nothing sits below a gated task except what it depends on, so the human reviews it before dependent branches land, and unrelated work is never held up behind it.

## Judging the plan {#prd.judging-the-plan}

A plan can pass lint and still be wrong: a task too big for one agent session, a task given a stronger model than it needs, a spec section that drifts from the PRD, a stack that bundles two features. Lint checks structure. Judging uses a decision model at each step of breaking the PRD down, so the plan a human approves is already sized right and routed to the right models.

The language model writes; a configurable decision model judges. TypeSafe's Jev is the initial provider; evaluate the [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions) as another provider behind the same `Judge` service. OpenAI Decisions supports bounded choices, condition probabilities and rubric scores. Provider adapters preserve the meaning of each answer type; a choice score is not assumed to be a calibrated probability of task success. Code applies provider-specific thresholds in `.cairn/config.json`, and unsupported or insufficient confidence leaves the draft unchanged.

Checkpoints in `prd plan`:

1. After the spec is written: is each section sized right? A section judged too large is broken down into smaller sections. Does it do everything the PRD sections it implements ask, does it add nothing they do not ask for, and could an agent build it without asking a question? Those are reported.
2. After tasks are drafted: is each task one reviewable diff? A task judged too large is broken down into smaller tasks, and the new tasks are judged again. Does it carry out its spec sections, does it reach for nothing they do not ask, and does its work fit the category the planner gave it? Those are reported; the planner's category stands.
3. Once tasks are the right size: which model and reasoning level does each task need? The configured judge's choice replaces the planner's only when it meets the routing threshold and the provider has been validated for automatic routing; experimental providers report recommendations only.
4. The stack as a whole: do the tasks that implement each PRD section build what it asks, can each task be built and tested with only the tasks it depends on, and is the stack one feature? Each PRD section and each task is asked about on its own, so a report names the one that failed. Those are reported.

Rules:

- A low-confidence answer never acts. It is reported as `unsure`, and the planner's draft stands.
- Each question asks for one judgment about one thing. An answer counts only when the probability of that answer clears the provider's threshold; how concentrated the rest of the answer is does not count.
- Planning also asks the judge narrow questions where code then acts: whether a part of the PRD describes something to build and what the judge notices about a drafted statement (see asking the person), whether a PRD edit changes what must be built, and which spec sections already build an item (see planning again). The same rules hold: an unsure answer, or no judge, leaves planning as it would be without one, and the plan output says what the judge changed.
- Breaking down is bounded: at most two rounds, so planning always ends.
- Judging never decides gates, IDs, branch names or order. Those stay deterministic.
- Judging shapes the draft before a human sees it. The plan output shows what was broken down and which models were changed, and why. The human still approves the plan.
- A spec section a human wrote or edited is never rewritten. Judging only reports on it.
- After the manifest is written, `prd judge` reports on it again and changes nothing. `prd judge --strict` exits non-zero on a flag, for CI.
- The selected judge's key comes from the environment: `TYPESAFE_API_KEY` for Jev or `OPENAI_API_KEY` for OpenAI. prddd never stores keys. Without the selected provider's credentials, prddd keeps the planner's drafts and reports that judging was skipped.
- Each judgment records a hash of what it judged. When the section or task changes, the judgment is stale, and `prd judge` asks again only for what changed.
- The judge provider and model version are pinned in config and recorded in `judgments.json`, along with the routing policy and candidate catalog version, so a decision can be traced to its inputs.

### Choosing models for tasks {#prd.judging-the-plan.routing}

- Model recommendations are not limited to Sonnet, Haiku and Opus. A configurable catalog can include Anthropic, OpenAI, Google and other models, with concrete model IDs, supported reasoning settings, capability descriptions, execution routes and dated cost information.
- Only models the person's configured runner can execute are eligible. The person declares their available subscriptions, API access and credits, plus preferences such as using existing subscriptions first, a spending ceiling or faster completion. Unknown quota and unavailable prices remain unknown; subscription access is not treated as API credit.
- Judge each task using its spec sections, declared files, complexity, risk, required tools and verification criteria. Recommend the lowest expected total cost of an accepted result within the person's quality and time constraints, including likely retries and repair work, rather than the lowest token price alone.
- The plan shows the recommended model and supported reasoning level, the evidence and policy behind the recommendation, uncertainties, and an eligible alternative when useful. Separate generated explanations from the judge's typed answers. A person can override the recommendation before approving the plan; the orchestrator remains responsible for execution.
- Start with curated capability descriptions. Use recorded execution outcomes as evidence when available: verification failures, review findings, retries, repair work, elapsed time and actual cost. Existing manifest assignments are a baseline, not correct-answer labels, and confidence alone does not prove a model will finish a task correctly. Once a category has enough history, routing follows it (see cost per verified task).

### Comparing decision providers {#prd.judging-the-plan.comparing}

- Evaluate OpenAI Decisions against Jev and the planner's existing assignments on the same 20–30 representative tasks, using the same spec evidence, candidate catalog and policy. Include mechanical edits, ordinary features and sensitive logic.
- Keep experimental recommendations advisory and preserve the manifest. Record provider/model versions, inputs, typed answers, disagreements, latency, token usage and cost. Provider confidence thresholds must be evaluated separately rather than copied between providers.
- Each provider judges from the same evidence on its own branch. The evaluation budget is one total shared by every provider, never split or copied per branch, so the cap holds across all of them.
- Use a configurable evaluation budget, initially capped at $5, with bounded requests and conservative cost estimates before each call. Stop when the next request could exceed the cap; missing pricing prevents starting the paid evaluation. Adding this requirement does not itself run an evaluation or spend credits.
- Compare a small set of recommended assignments through actual task execution and acceptance checks before enabling automatic routing. Judge quality by successful completion, review and repair effort, elapsed time and total cost; agreement with previous labels is not sufficient.

### Labels for judgments {#prd.judging-the-plan.labels}

A verdict says what the judge thought. Nothing yet says whether it was right, so no threshold, question or provider can be checked against what happened. A label is the correct answer to one question about one target. prddd collects labels as people plan and as tasks run, so that a later change to the judge can be measured before it is made.

- A label holds the question, the target, the correct answer in the question's own answer type (yes or no, a level, or an option), where it came from, who gave it and when. {#prd.judging-the-plan.labels.record}

  Done when:

  - After a person labels task t3's `size` question `too_large`, the exported label shows the question, the target t3, the answer `too_large`, that it came from a person, who gave it and when. {#prd.judging-the-plan.labels.record#v1}
  - A label for a question answered with a level or with one of several options holds a level or one of those options, never a yes or no. {#prd.judging-the-plan.labels.record#v2}

- A label is stored with the input the judge was given and the answers it returned, side answers included, as they were at the time. The example stays whole after the section or task changes, and a label is never moved to a later version of its target. {#prd.judging-the-plan.labels.example}

  Done when:

  - After a spec section is labelled and then edited, its exported example still shows the section text the judge was given and the answers it returned at the time, including side answers. {#prd.judging-the-plan.labels.example#v1}
  - After a labelled section is edited and judged again, the new judgment has no label, and the label stays with the earlier version. {#prd.judging-the-plan.labels.example#v2}

- A person gives a label with `prd label <target> <question> <answer>`, for any judgment and whatever its verdict. A `human:` actor is recorded with it. {#prd.judging-the-plan.labels.person}

  Done when:

  - Running `prd label t3 size right` records the label with a `human:` actor naming the person, and does so whether the judgment it answers was a pass, a flag or unsure. {#prd.judging-the-plan.labels.person#v1}

- When a plan review shows a `flag` or an `unsure`, it prints the `prd label` line that would settle it. The review never waits for a label.
- Code derives a label from a task's attempts, and only where the outcome settles the question (see cost per verified task). {#prd.judging-the-plan.labels.outcomes}
  - A task verified on its first attempt was one reviewable diff, and its model and reasoning level were enough.
  - A task that failed for `checks` or `agent` and was verified after an escalation needed more than the model or reasoning level it first ran with.
  - A task a person broke into smaller tasks after an attempt failed was too large.
  - `infra` and `upstream` failures give no label. Being enough does not make a model the cheapest that would have been, so an outcome label says `enough` or `not enough` and nothing finer.

  Done when:

  - A task that is verified on its first attempt gets derived labels saying it was one reviewable diff and that its model and reasoning level were `enough`. {#prd.judging-the-plan.labels.outcomes#v1}
  - A task that fails for `checks` or `agent` and is then verified after an escalation gets a derived label saying its first model or reasoning level was `not enough`. A task a person breaks into smaller tasks after a failed attempt gets a derived label saying it was too large. {#prd.judging-the-plan.labels.outcomes#v2}
  - A task whose only failed attempts failed for `infra` or `upstream` gets no derived label for those attempts. {#prd.judging-the-plan.labels.outcomes#v3}

- A label from a person replaces a derived label for the same question and input. Two people who disagree are both kept, and the example is left out of any score until one of them changes theirs.
- Labels are data. A label never changes a verdict, a model, a gate or the plan.
- Labels stay in the repo's `cairn.db` beside the attempts, subject to redaction. `prd labels export` writes them as JSON Lines, one example per line, for a tool outside prddd to read. {#prd.judging-the-plan.labels.export}

  Done when:

  - Running `prd labels export` writes a JSON Lines file with one labelled example on each line. {#prd.judging-the-plan.labels.export#v1}
  - In the export, an example whose judged input contained an API key shows that key redacted. {#prd.judging-the-plan.labels.export#v2}

- `prd stats --judge` prints, for each question, how many labels it has by source, how often the verdict agreed with them, and how the labelled answers fall among `pass`, `flag` and `unsure`. A question with fewer than 30 labels shows its count and no rates. {#prd.judging-the-plan.labels.stats}

  Done when:

  - Running `prd stats --judge` shows, for each question, how many labels it has from each source, how often the verdict agreed with the labels, and how the labelled answers are split among `pass`, `flag` and `unsure`. {#prd.judging-the-plan.labels.stats#v1}
  - A question with 29 labels shows its label count and no rates. When it reaches 30 labels, its rates appear. {#prd.judging-the-plan.labels.stats#v2}

Done when:

- When a plan review shows a `flag` or an `unsure` judgment, it prints the `prd label` command that would settle it, and the review continues without waiting for a label. {#prd.judging-the-plan.labels#v1}
- After a person labels a flagged task's judgment, the task's verdict, model, gate and place in the plan are the same as before. {#prd.judging-the-plan.labels#v2}
- When two people give different answers for the same question and input, both labels are kept and that example is left out of the scores in `prd stats --judge` until one of them changes their label. A person's label replaces a derived label for the same question and input. {#prd.judging-the-plan.labels#v3}

### Side questions {#prd.judging-the-plan.side-questions}

A decision model answers each question in one pass. A question that needs several things weighed at once, such as whether a spec section does everything its PRD sections ask, often comes back near the middle. A side question is a narrower yes-or-no question about the same input, asked in the same request, whose answer might later inform the main one. This version records side answers and does nothing with them.

- A question can carry a short list of side questions, written by hand beside it. The first are for the section questions `faithful` and `inScope`, at most five each. {#prd.judging-the-plan.side-questions.declared}

  Done when:

  - With side questions on, judging a spec section records an answer to each side question written for `faithful` and `inScope`. {#prd.judging-the-plan.side-questions.declared#v1}
  - A sixth side question written for `faithful` is refused. {#prd.judging-the-plan.side-questions.declared#v2}

- Side questions are asked in the same request as their question, so the input is sent once. {#prd.judging-the-plan.side-questions.same-request}

  Done when:

  - With side questions on, the run log shows the same number of judge calls for a spec section's `faithful` question as with them off, and the section's input is sent once. {#prd.judging-the-plan.side-questions.same-request#v1}

- A side answer is recorded in the judgment beside the answer it belongs to, with the wording that was asked. It gets no verdict, is not counted by `prd judge --strict`, and never changes a verdict, an action or a routing choice. The rule that each verdict comes from one answer to one question still holds. {#prd.judging-the-plan.side-questions.advisory}

  Done when:

  - In a section's judgment, each side answer appears beside the `faithful` or `inScope` answer it belongs to, with the exact wording that was asked, and with no verdict. {#prd.judging-the-plan.side-questions.advisory#v1}
  - `prd judge --strict` exits zero when every main answer passes and only a side answer is no. {#prd.judging-the-plan.side-questions.advisory#v2}
  - Turning side questions on leaves every verdict, action and routing choice in the plan the same. {#prd.judging-the-plan.side-questions.advisory#v3}

- Side questions are off unless `judge.sideQuestions` is on in `.cairn/config.json`, because they add to the cost of each call. The run log records what each call cost, as it does now.
- Rewording a side question starts its record again: answers to the old wording are kept and never mixed with the new.
- Once a question has labels, `prd stats --judge` shows for each of its side questions how the labelled answers split between its yes and its no. A side question whose split is the same on both sides is telling nothing and can be deleted. {#prd.judging-the-plan.side-questions.stats}

  Done when:

  - Once `faithful` has labels, `prd stats --judge` shows, for each of its side questions, how the labelled answers are split between that side question's yes and its no. {#prd.judging-the-plan.side-questions.stats#v1}

Not in this version: combining side answers into a verdict, fitting thresholds per question from labels, and writing side questions with an optimizer such as [SideQuestions](https://github.com/cmpnd-ai/dspy-side-questions). Each of those changes how a verdict is reached. It needs a change to this PRD, at least 100 labels for the question, and a comparison on labelled examples it was not fitted on that shows it beats the single answer.

- prddd stays TypeScript. An optimizer written in another language runs outside this repo and outside `pnpm check`, reads the file `prd labels export` writes and nothing else of prddd's, and hands back a list of side questions with their weights and thresholds. A person brings a result in as a change to the questions and the config, reviewed like any other. An exported example therefore carries everything such a tool needs: the question's wording and criteria, the input, every answer and the label. {#prd.judging-the-plan.side-questions.outside}

Done when:

- When `judge.sideQuestions` is off in `.cairn/config.json`, judging records no side answers. When it is on, judgments include side answers, and the run log shows what each call cost. {#prd.judging-the-plan.side-questions#v1}
- After a side question is reworded, the answers given to the old wording are kept and are reported apart from the answers to the new wording. {#prd.judging-the-plan.side-questions#v2}

### Cloudflare AI Gateway {#prd.judging-the-plan.gateway}

- Cloudflare AI Gateway is the preferred route for API-based planner and judge calls, using configured endpoints and authentication. Use [Cloudflare AI Gateway](https://www.cloudflare.com/products/ai-gateway/) with the person's provider credentials so existing eligible provider credits can be used. Subscription-backed local CLI planning keeps the CLI's own sign-in. Direct provider API access remains an explicitly configured fallback; prddd never silently bypasses the gateway.
- To use existing OpenAI API credits, authenticate with a key for the OpenAI project and organization holding those credits. Cloudflare can forward the provider key from request headers or use an explicitly configured [BYOK stored key](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/). Usage remains billed to the provider account, subject to its credit eligibility and expiry. prddd stores neither provider nor gateway secrets in project files or logs.
- Cloudflare [Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/) uses a separate Cloudflare balance. It does not transfer OpenAI credits. The chosen billing route is explicit and must not silently fall back to another paid balance.
- Verify the actual Decisions endpoint, answer semantics and usage reporting through the gateway before claiming support; OpenAI-compatible chat support alone is insufficient. If the endpoint is unsupported, report it and let the person configure direct OpenAI access. Gateway routing must preserve the selected judge model, and request logging and retention must be explicitly configured for repository content.

## Cost per verified task {#prd.outcomes}

A cheap model that needs three attempts can cost more than a dear one that passes on the first. What a plan should keep low is the cost of a task that passes verification, not the price of a token. prddd records what every attempt at a task cost and whether it passed, and routes later tasks on that record instead of on fixed assumptions about which model is best.

For example, on 100 feature tasks each:

|                         | Model A | Model B | Model C |
| ----------------------- | ------: | ------: | ------: |
| First attempt costs     |   $0.20 |   $0.30 |   $0.80 |
| First-pass verification |     55% |     90% |     95% |
| Tasks verified          |      92 |      98 |      99 |
| Total cost per task     |   $0.46 |   $0.34 |   $0.85 |
| Cost per verified task  |   $0.50 |   $0.35 |   $0.86 |

Model B costs half as much again as A per attempt and is the cheapest per verified task, so prddd routes feature tasks to B. The figures are made up; they show the arithmetic, not any provider.

History stays in the repo's `cairn.db`. Nothing is sent to a prddd service, and nothing is pooled across repos.

### Attempts {#prd.outcomes.attempts}

- An attempt is one agent session on one task, from its `running` event to the `done` or `failed` event that ends it. A task can have several.
- A task is verified when its checks pass on its branch: the tests its spec sections name and the repo's check command (`pnpm check` in this repo). `done` means verified; an agent saying it is finished is not enough. A change an attempt makes to a check, a lint rule or a test it did not write fails verification, as the hooks in this repo already enforce.
- A retry is a new attempt with the same model and reasoning level. An escalation is a new attempt with a stronger model or a higher reasoning level, or the task handed to a person. A repair after review is a new attempt on the same task. Review and conflict-resolution sessions on a task count toward its cost.
- Each attempt records the model ID and reasoning level it ran with, the harness that ran it (Claude Code, Codex, Pi) and its version, when it started and ended, its input, cached input, output and reasoning tokens, its cost, the billing route that paid for it, and its outcome. The orchestrator reports these (see Orchestrator contract).
- A failed attempt says why: `checks` (the work did not pass), `agent` (the agent stopped or gave up), `infra` (the runner, the provider or the network failed) or `upstream` (a dependency was wrong). Only `checks` and `agent` failures count against the model; `infra` and `upstream` attempts add their cost to the task and nothing to the model's failure rate.
- When the facts leave a failure's reason between two, the judge chooses: failed checks are `checks` or `upstream`, from the check output and the task's dependencies; an agent that stopped without verifying is `agent` or `infra`, from the session's last turns and the runner's errors. The attempt records that the reason was judged. An unsure answer, or no judge, keeps the reason the orchestrator gave, and the judge never changes whether an attempt verified.
- Cost comes from the provider's or the gateway's usage report, priced from the catalog's dated prices, and the report is kept as it came beside the normalised numbers. A missing number is unknown, never zero. An attempt run on a subscription records its tokens with cost `null` and route `subscription`; prddd does not invent a price for it.
- Each task can set a limit on attempts and on cost in config, with defaults for the repo. A task that reaches its limit without verifying is `failed` for good and is counted as a terminal failure.
- Attempts are stored in `cairn.db` under their session IDs, beside the session log.

### Session cost estimates {#prd.outcomes.session-cost}

A person can see what a session would have cost at API prices and how much subscription allowance it used. These are separate estimates, not billed cost. A subscription attempt keeps cost `null` for the existing cost metrics.

- Start with Codex usage records explicitly linked to prddd session IDs and tasks. Record actual model IDs and reasoning settings per call, including changes within a session. The planned model is not evidence of what ran; missing usage remains unknown.
- Calculate `API-equivalent cost` from each call's uncached input, cached input and output using dated model rates, with applicable cache-write, service-tier and context-length pricing. Reasoning tokens already included in output are not charged again; reasoning level is not another price multiplier. Keep the rate source, effective date, assumptions and usage coverage. Missing prices produce a partial estimate or an unknown value, never a guessed price. Identify excluded tool charges.
- Normalise cumulative snapshots before summing usage. Reimporting or resuming a session, or linking several commits to it, must not count usage again. Include linked subagent, retry, review and repair sessions once. Shared sessions need an explicit allocation before assigning their costs to individual tasks; unassigned usage remains unassigned.
- Store subscription allowance snapshots with their observation time, usage percentage, window, reset time and allowance identity. Show the provider-reported account allowance used and remaining. Do not assume a fixed weekly token cap or derive one from API prices. Keep separate allowance windows separate.
- Estimate a session's allowance consumption only when snapshots cover the same allowance and reset window and the change can be attributed to that session. Concurrent sessions, other devices and other products may share the account allowance. When they cannot be separated, show the account change as context and the session share as unknown. Explain rounding and missing snapshots; a reset must not produce negative consumption.
- Optionally show `Allocated subscription cost` when the person supplies their fee, currency, billing period and the share to allocate to prddd. Distribute that budget among included sessions in proportion to their API-equivalent estimates for the period. State the method and coverage; an open period is provisional. Missing estimates or a zero denominator leave allocation unknown. This accounting allocation is neither a provider charge nor a measurement of allowance consumed, and does not enforce a spending cap.
- Keep usage and estimate provenance beside the session in `cairn.db`, subject to redaction. Account allowance and subscription fee details stay local and are excluded from public demos and shared exports by default.

Done when:

- Cached input and reasoning output yield a reproducible estimate with no double counting, even when the model changes mid-session. Missing rates leave a visible gap in coverage.
- Importing a session twice or linking two commits to it leaves the task total unchanged. A linked subagent contributes once.
- A subscription session displays an API-equivalent estimate while billed cost stays unknown. Concurrent activity that prevents attribution leaves its allowance share unknown, and a reset cannot create negative usage.
- A complete billing period's configured budget is allocated reproducibly; incomplete data or a zero denominator cannot produce a misleading dollar allocation.

### Metrics {#prd.outcomes.metrics}

Each is reported per task and summed per model, reasoning level, harness and task category:

- Cost per verified task: the cost of every attempt, failed ones included, divided by the number of tasks that ended verified. A task that never verified adds its cost and no task.
- First-pass verification rate: the share of tasks whose first attempt verified.
- Time to completion: wall-clock time from a task's first `running` event to its verified `done`, less any time held at a human gate or behind a conflict hold.
- Retry rate and escalation rate: retries and escalations per task.
- Terminal failure rate: the share of tasks that reached their limit without verifying.
- Cost per attempt, and the share of attempts that failed verification.
- Cache utilization: cached input tokens over all input tokens.
- Reasoning tokens: total reasoning tokens per verified task, where the provider reports them.
- Review findings per verified task: the second-model review's findings that the judge labels as breaking the spec or a bug, so repair work counts as evidence (see choosing models for tasks). A label never blocks landing and never resolves a note.

A metric whose tasks include attempts with unknown cost says how many it left out; it never counts them as free. Every metric is shown with the number of tasks behind it.

### Task categories {#prd.outcomes.categories}

- Each task has a `category` in the manifest, chosen by the planner from a list in `.cairn/config.json`. The default list is `mechanical` (renames, moves, config), `feature`, `ui`, `test`, `schema`, `refactor`, `bugfix` and `docs`. A repo can add its own; the router reads the list and has none built in.
- `prd lint` fails a task whose category is not in the list.
- Judging asks which category each task's work fits and reports a disagreement with the planner's choice. It never changes the category.
- History is kept per category, so a model that is cheap for mechanical edits and expensive for schema changes is routed to each on its own record.

### Routing from history {#prd.outcomes.routing}

- At the third checkpoint of judging the plan, prddd ranks the eligible models, reasoning levels and harnesses in each task's category by cost per verified task, among those whose first-pass rate and time to completion meet the thresholds in `.cairn/config.json`. A more expensive model is not assumed to be better, nor a cheaper one to be cheaper.
- History counts only when a choice has at least five finished tasks in the category, a number set in config. Below that, the catalog and the judge choose as in choosing models for tasks, and the plan says the choice has no history.
- Recent tasks count, not all of them: by default the last 30 per model, reasoning level, harness and category. A new model ID starts with no history, so a new model version starts over.
- History ranks only eligible models and keeps the person's preferences, such as subscriptions first or a spending ceiling. The top-ranked choice is the recommendation; when the judge would choose differently, the plan shows both. The person approves the plan as before and can override any task's choice.
- Routing from history starts in shadow: the plan shows and records its recommendation but keeps the planner's or the judge's choice, and `prd stats` compares what was recommended with what ran and how it did. It changes a task's model only once `routing.adaptive` is on in config. Turning it off returns to the planner's and the judge's choices.
- A share of tasks set in config, 0 by default, goes to the second-ranked eligible choice so that a model with little history can earn some. Only tasks with no human gate explore. The plan marks those tasks as exploring.
- Each recommendation records in `judgments.json` the candidates it ranked, their estimated cost and first-pass rate, the task counts behind them, the constraints that applied, and whether it explored, so a routing decision can be traced to the outcomes that made it.

### Reporting {#prd.outcomes.reporting}

- `prd stats` prints the metrics per category, model, reasoning level and harness for this repo, with the number of tasks behind each, and the estimated cost of each routed task beside what it cost. `--category` and `--since` narrow it; `--json` prints it for scripts.
- The task detail in the viewer lists each attempt (model and reasoning, harness, outcome and failure reason, time, tokens and cost) and the routing decision that chose its model.

## Conflict-aware ordering {#prd.conflicts}

Tasks on different stacks run at the same time, and two that change the same code conflict when the second one restacks. prddd predicts which tasks are likely to conflict and orders the work to avoid it: at plan time by shaping the stacks, and during a run through the orchestrator, which decides what starts, what waits and what each agent is told as the picture changes.

### Predicting a conflict {#prd.conflicts.predicting}

Every pair of tasks that can run at the same time gets a conflict score.

- The base is the files both tasks plan to change. Once a task is running, its actual diff and the file its agent is in (from presence) replace the plan's guess.
- A file that changes often in the repo's history weighs more. Files that usually change in the same commit count as shared, so a task in `model.ts` and another in `update.ts` still score.
- Files differ in how they conflict. A generated file, such as a lockfile or the demo trace, is rebuilt after a restack and scores nothing. A file tasks only add lines to, such as an index of exports, scores low. Both are path patterns in `.cairn/config.json`, like `humanPaths`.
- A score says why: the files and the reason each one counts, so a person can check it.

### At plan time {#prd.conflicts.planning}

- When two tasks in a new plan score high, the planner may put one on top of the other instead of running them side by side. The manifest records that ordering apart from `dependsOn`, with its reason, so the plan still says what each task needs and `prd lint` can tell an ordering from a dependency.
- The plan output lists each high-scoring pair and what was done about it. A person can undo a stacking at the task review.
- A task already in the manifest is never moved (see planning again). For those, prddd recommends the change, such as putting one stack on another or starting one task before another, and a person applies it.
- The plan flags a file that many parallel tasks share: the better fix may be to split the file, not to reorder the work.

Done when:

- Draft: With no judge configured, `prd plan` on three parallel tasks that all change an existing `src/store.ts`, each naming a different one of its three declarations, none of which uses another, prints that file under `hotspots` with `split the file` and each task's declaration. {#prd.conflicts.planning#v1}

### While running {#prd.conflicts.running}

The orchestrator keeps the scores current from events, commits and presence, and acts on them.

- When several tasks are ready, it starts the one that scores lowest against what is running. It never leaves an agent idle only to avoid a risk.
- It can hold a ready task back while a high-scoring task runs, and starts it when that task lands. A held task stays `pending`; its event names the task it waits on.
- When two running tasks start to change the same lines, it tells both agents: the other task, the files, and which one goes first. The second restacks onto the first as soon as the first lands, not at the end.
- It never stops a running agent on its own. Stopping or reassigning running work is for a person.
- Every hold, reorder and message is an event, so the viewer shows it and the trace explains why work ran in the order it did.
- Messages to agents come from the orchestrator, not from other agents (see the non-goals). They reach agents through the room once it exists (see multiplayer), and through a message board adapter before then.

### Landing order {#prd.conflicts.landing}

- Of two conflicting stacks, the smaller or nearer-done one lands first, and `prd status` shows the order.
- When a stack lands, every running or waiting stack that scores against it is told to restack at once.
- prddd checks that order before `prd status` shows it: it lands the stacks in that order on an in-memory copy of the repository, and when the copy hits a conflict it tries the other order on a copy of its own. The real repository is never touched.

### Learning from conflicts {#prd.conflicts.learning}

- Every conflict a restack actually hits is recorded with its files and the score the pair had.
- `prd status` reports how often a high score conflicted and how often a low one did, so the weights can be checked against the repo.

## Relations {#prd.relations}

A plan is a graph, not a list. A task needs other tasks, builds spec sections and names PRD sections. A spec section implements PRD sections and list items. A test proves a statement. A person reading one PRD section wants to know what has to be built before it, what waits on it and what can start now, and an agent picking up a task wants the same. prddd answers these questions from one index, so the viewer, the CLI and the orchestrator cannot give different answers to the same question.

### Kinds {#prd.relations.kinds}

A relation has a kind and two ends. An end is a task, a spec section, a PRD section, a list item, a statement or a test, named by its ID.

| Kind          | From         | To                  | Recorded in                                                    |
| ------------- | ------------ | ------------------- | -------------------------------------------------------------- |
| needs         | task         | task                | `dependsOn` in the manifest                                    |
| built on      | task         | task                | `parent` in the manifest                                       |
| ordered after | task         | task                | the manifest's conflict ordering (see conflict-aware ordering) |
| builds        | task         | spec section        | `specSections` in the manifest                                 |
| names         | task         | PRD section or item | `prdSections` in the manifest                                  |
| implements    | spec section | PRD section or item | `Implements` in the spec                                       |
| depends on    | spec section | spec section        | `Depends on` in the spec                                       |
| proves        | test         | statement           | the spec section's tests (see done when)                       |

- The kinds are declared once, in the contract. More will come, between tasks first. Adding one changes that declaration and the file that records it, not each place that reads relations.
- The records in `.cairn/` stay flat: one file each, naming each other by ID (see plan files that merge). No file stores the graph.

### Between sections {#prd.relations.sections}

Nobody writes down that one PRD section needs another. It follows from the tasks.

- A PRD section or list item needs another when one of its tasks needs a task of the other, and that task is not also one of its own.
- The link carries the pairs of tasks that make it, so a person can check why it is there.
- A section's links include its list items' links, as its status does.
- The answer is the direct links unless a person asks for more. Everything before a section, or everything after it, is given on request, in build order.

### The index {#prd.relations.index}

- `@prddd/core` builds the index from the manifest and `spec.json`, or from a trace, with one function that reads nothing else. It is built again when either changes and is never saved.
- For any ID and any kind it answers both ways: what this points at, and what points at it.
- For the kinds between tasks it also answers everything a task needs, directly or through other tasks, everything that needs it, and an order in which the tasks can be built.
- A pending task can start when every task it needs is `done` or `landed`. For any other pending task the index names the unfinished tasks it waits on, and for any task the unfinished tasks that wait on it.
- A relation whose other end does not exist is left out and reported by `prd lint`. A cycle in what tasks need is a lint error that names the tasks in it.
- Every part of prddd that asks one of these questions asks the index: `prd lint`, `prd status`, the stack layout, the orchestrator's choice of what to start, and the viewer. None of them works an answer out again from the files.

Done when:

- Making t71 depend on t73 in this repo's manifest fails `prd lint` with an error that names t71, t72 and t73 as a cycle.
- A task whose only unfinished dependency is marked done shows as able to start in `prd status` and in the viewer at the next read, with no other file changed.

## Redaction {#prd.redaction}

Before writing session JSONL, strip values matching env var names from `.env*`, common token patterns (API keys, bearer tokens, private keys), and anything in a user-supplied deny list. Log redaction counts per file. Fail closed: if redaction errors, do not write the session.

## Viewer {#prd.viewer}

The same per-PRD reader runs in the hosted workspace and locally through `prd serve`. The local trace view polls or watches `.cairn/` and git. The hosted workspace adds document creation, basic markdown editing, discussion, history and sharing, as defined in Hosted launch. Reading a PRD does not require a spec or stack; their panes become available when those artifacts exist.

Open directly to the PRD in one column. For a feature with a plan, show a short progress summary above the prose. Lead with decisions waiting on the reader, then work that can start. Each entry names the requirement, explains the decision or next step in a sentence, and opens the relevant task or evidence. For example, “Review the migration to unblock importing saved views” opens the review. If all remaining work is underway or blocked, say what is running or what it waits for. When everything has landed, show that outcome. A PRD without a plan opens as a document.

Alongside each requirement, show its status in words. Expand it to see its tasks in build order, with the reason a blocked task is waiting and a link to the work it needs. Use the same dependency and status data as the stacks view. Opening a diff or a task and coming back returns the reader to that requirement. A direct link to a task or passage opens its target immediately.

In that same summary, show recent completed work by requirement, with when it changed and who contributed. Say what each recorded participant did: an agent implemented the change, a person reviewed it, or a teammate made a product decision. Use the requirement's wording so a reader can explain what changed. Only name a contributor or decision owner when the record identifies one. Describe merged work as landed; claiming customers can use it requires evidence of release.

Offer “View stacks” when someone wants to inspect branches and dependencies across the whole plan. Returning to the PRD keeps their place. The three-pane layout below and the Curves prototype in `.cairn/design/prd-curves.html` describe that optional view. The generated Mermaid stack diagram remains available in the spec.

Done when:

- Draft: Opening a feature with a migration waiting for review shows the named decision above the PRD. Following it opens the task and its evidence without first opening a diagram. {#prd.viewer#v1}
- Draft: Expanding a blocked requirement shows which task it waits for in words. Opening “View stacks” shows the same dependency, and returning takes the reader to that requirement. {#prd.viewer#v2}
- Draft: After an agent implements saved filters and Maya approves the change, their contributions appear under “Save filters”. An engineering manager can tell what Maya did, and a product teammate can tell that saving filters has landed while sharing them is still awaiting review. {#prd.viewer#v3}

Layout of “View stacks”:

- Left pane: rendered `prd.md`, read as a document. Each section shows its status rolled up from its tasks (see Reading the plan).
- Middle pane: the spec sections that implement the section being read, as cards with their tasks inside (see Spec cards).
- Right pane: the stacks, drawn over the base branch the way the stack diagram in `.cairn/stacks.md` draws them (see Stacks).
- Curves: SVG bezier curves linking the PRD section to its spec cards, and each task in a card to the same task in the stacks. Hovering any node highlights its full chain.
- Task detail panel: the task's code, its commits (each opens the code view), its agent session, events timeline, gate reasons, and judgments (see Task detail).
- Judgment markers: a spec card or task with a `flag` or `unsure` judgment shows a marker. Stale judgments are shown as stale.
- Top bar: the feature's name, search (see Fuzzy search), the models and reasoning switch (see Models and reasoning), and who else is here.

The look is the prototype's paper look: ink borders, hard offset shadows and solid colour fills on headers. No gradients, and no accent stripe down the side of a card. It comes in a light and a dark palette and follows the system's setting, with no switch.

The reader replaces the canvas that could be panned, zoomed and rearranged. There is no pan or zoom, no dragging a document or a task card, no Fit and no Reset layout. Each pane scrolls on its own, and the panes can be made wider or narrower (see Panes).

Suggested stack: an Effect UI SPA for the viewer (see Effect UI) and a markdown renderer that preserves heading IDs. The local Node server exposes `.cairn/` files, `git log --format` with trailers and reads from `cairn.db`; the hosted Worker provides authenticated workspace and document operations. Demo, local and hosted data sources are selected explicitly, not inferred from whether the bundle is a production build.

[ProseKit](https://prosekit.dev/) and [Tiptap](https://tiptap.dev/) are candidates for browser editing. Evaluate both against this PRD: renaming a heading should produce a one-line markdown diff, preserve its explicit ID and leave existing passage comments attached to unchanged text. Duplicating a list item with an ID should give the copy its own ID. For later simultaneous editing, ProseKit offers a [Loro extension](https://prosekit.dev/extensions/loro/).

### Reading the plan {#prd.viewer.reader}

- The PRD pane shows the whole document as prose, with its headings, lists, tables, code and diagrams. At its top are the feature's title and how many of its tasks are done.
- Under each heading is one status line: the section's status, how many spec sections implement it and how many of its tasks are done, such as `in progress · 3 spec · 5/12 tasks`. A section that no spec section implements says why instead: the spec defers it, the spec treats it as context that needs no code, or nothing maps to it, which `prd lint` reports.
- Each heading shows its section ID. Clicking the ID copies it.
- The section at the top of the PRD pane is the current section. The spec pane and the stacks pane always show the current section's chain, so scrolling the PRD walks the plan.
- Clicking a status line pins that section: it stays current while the PRD scrolls. Clicking it again, or pressing Escape with no panel open, unpins it. One section is pinned at a time.
- Nothing in the viewer edits a file.

Done when scrolling the PRD on this repo changes the spec cards and the lit stacks to the section at the top of the pane, and a pinned section stays current while the PRD scrolls.

### List items {#prd.viewer.items}

A list item with an ID (see section IDs) reads as a small section inside its section.

- The item ends with its annotation: a status dot, how many spec sections implement it and how many of its tasks are done, such as `1 spec · 2/7 tasks`. An item that nothing maps to says so in its place. The item's ID shows on hover and copies on click.
- The heading's status line still counts the whole section, its items with it.
- Hovering an annotation lights the item's chain: the spec cards that implement it, their task rows and its tasks in the stacks, with a curve from the item to each card. Clicking it pins the item, which stays current like a pinned section: the spec pane shows only its cards and the stacks light only its tasks. Clicking it again, or Escape, unpins it.
- From the other side, a spec card's `Implements` chips name items as well as sections, and clicking one scrolls the PRD to the item and marks it. Hovering a task row or chip marks the items it builds, and the task detail lists them with what it traces to.

Done when the CLI section of this repo's PRD shows each command with its own status and task count, pinning `prd lint` leaves lit only the cards that implement it and their tasks, and opening one of those tasks marks the `prd lint` item.

### Spec cards {#prd.viewer.spec-cards}

The spec pane shows one card for each spec section that implements the current PRD section, in the spec's order.

- A card's header has the spec section's title and how many of its tasks are done. Under it is a one-sentence summary of the section, taken from `spec.json`.
- The tasks that build a spec section are rows inside its card, not separate nodes. A row shows the task's status, ID and title, `GATE` for a human gate, and its commit count or, before it has any, its status. A task that names the PRD section but none of these spec sections is listed in a last card, so every task of the section is on the pane.
- One control sets how much of every card shows: titles only, the summary, or the full spec section. The full section is the section's markdown rendered the way the PRD is: prose, lists, tables, code and diagrams, with its key list (`Implements`, `Files`, `Depends on`) as chips.
- Clicking a card's header opens or closes that card alone, whatever the control says. Changing the control sets every card to it.
- Clicking a task row opens the task detail.

Done when the Viewer section of this repo's PRD shows a card for each spec section that implements it with its tasks inside, and the control switches all of them between titles, summaries and full sections.

### Stacks {#prd.viewer.stacks}

The stacks pane is the plan's stack diagram, live and whole. Every stack is always on the pane, so a person sees where the current section's work sits in the plan, where `main` is and what is done. Anyone who knows the diagram in the spec should find the same picture in the viewer: the same boxes, the same tasks in each, read the same way. Work that is finished folds out of the way, so the forks still to build or review stand out from the history they were built on.

- One box per stack, numbered as the stack diagram numbers it. A stack is a task that starts from the base branch and every task built on it through parent branches. Stacks are numbered in the order of their first task. A box's label, `Stack N · <area>`, shows on hover; the area is the part of the spec its first task builds.
- Inside a box, tasks read bottom to top, each above its parent, with a solid arrow from the parent up to it. A fork puts the children side by side in the same box, with an arrow to each, and the task they share sits centred beneath them. Chips are spaced so every arrow can be read. These arrows always show.
- A finished trunk folds. Starting at a box's root, the run of `done` or `landed` tasks up to the first fork or the first unfinished task becomes one segment at the bottom of the box, showing its first and last IDs, its area and its count, such as `t45–t52 · viewer · 8 done`. The columns above it stand on the segment as if each started from it. A run of one task stays a chip. Clicking the segment unfolds it into its chips, and clicking again folds it. Folding changes only what this viewer window shows, not the plan or other participants' views. An arrow to or from a folded task ends on its segment.
- Each column a fork starts is labelled at its foot with the part of the spec its first task builds: the last part of that task's first spec section, such as `fuzzy-matching`. A fork of a large stack reads as its own feature. The labels and the layout come from the manifest and the spec alone; no task ID is written into either.
- The base branch (`main`) is a bar under everything, and it stays in view while the pane scrolls. The bottom row holds the stacks that start from it now. A stack that waits for other stacks sits one row above the highest of them. Reading up the page is reading forward in build order, and the stacks in one row can be built at the same time.
- A task is a chip: a status dot and its ID, with a red border for a human gate. Its title, branch, worktree and status show on hover. Clicking it opens the task detail.
- A task's dependencies on other stacks are dashed arrows, from each task it needs to it. They show only for the task that is hovered, focused from the keyboard or open in the detail panel: the arrows into it and out of it, with the tasks at their other ends lit. With no task in focus, no dashed arrow is drawn, so the diagram never becomes a web of lines.
- The tasks of the current section stand out, and their stacks with them. A folded segment holding one of them, or the selected task, stands out too. Every other task is dimmed but can still be read and clicked.
- Above the diagram: how many stacks hold the current section's tasks, how many of the plan's tasks are done, and a legend.

Done when choosing “View stacks” on this repo shows the same stacks with the same tasks and the same parent arrows as the stack diagram in `.cairn/stacks.md`, and a test fails when the two disagree. Stack 24's finished trunk, t45 to t52, shows as one segment of eight, centred under arrows to the stacks fork (t69 → t70), the fuzzy search fork (t71 → t72 → t73) and the code view fork (t75 → t53 → t54), each labelled, with t54's own fork to t67 and t81 drawn the same way; it unfolds into the same chips as the diagram. Polling, t68, is its own stack: hovering t52 draws a dashed arrow from it to t68, and hovering t68 with the trunk folded draws the same arrow from the segment. In Stack 13, t19 → t20 splits into the lint chain t25 → t26 → t27 → t66 and t111.

#### Focusing a task's chain {#prd.viewer.stacks.focus}

The whole diagram shows where a task sits, but not the order its work comes in or what each step is for. Clicking a task in the stacks pane focuses the pane on the task's chain: one column of every task it needs and every task that needs it, in build order, each with enough of its plan to read what it does.

- Clicking a chip opens the task detail, as before, and replaces the diagram with the task's chain. Below the task are the tasks it needs, directly or through other tasks, and above it the tasks that need it, in build order, so the column reads up from `main` as the diagram does. A parent and a dependency on another stack count alike.
- Each task in the column shows its status, ID, title and gate, its model and reasoning while that switch is on, the tasks it needs directly, and the summary of each spec section it builds, so a person can read what each step does without opening it.
- The focused task stands out. Finished tasks next to each other in the column fold into one row with their first and last IDs and their count, such as `t35–t141 · 39 done`, and clicking it shows them. A run of one stays a task. The focused task never folds.
- Clicking a task in the column focuses the column on it and opens its detail. Hovering one lights its chain in the other panes, as hovering its chip does.
- Above the column, in place of the legend: the focused task's ID and title, how many tasks come before and after it, how many in the column are done, and an `All stacks` button that brings the diagram back. Escape with no panel or list open does the same before it unpins a section.
- Focusing changes only this window, as folding a trunk does.

Done when:

- Draft: Clicking t156's chip in the stacks pane on this repo opens its detail and shows one column, with the tasks t156 needs below it and the tasks that need it above, each with its title and the summary of its spec sections, and the finished tasks between them folded into runs. {#prd.viewer.stacks.focus#v1}
- Draft: Clicking a folded run in the column shows its tasks, clicking one of them focuses the column on it, and `All stacks` or Escape brings back the whole diagram. {#prd.viewer.stacks.focus#v2}

### Models and reasoning {#prd.viewer.models}

A person should be able to see which model did what. Each task has the model and reasoning level the plan chose for it and, once it has run, the ones it ran with.

- In “View stacks”, a switch in the top bar shows or hides models and reasoning across its panes. The default PRD progress summary uses task status and the next action.
- With it on, each task row in a spec card ends with `model · reasoning`; each chip in the stacks takes its model's colour (purple opus, blue sonnet, yellow haiku) and a short reasoning mark (`lo`, `med`, `hi`, `xhi`); each spec card's header has one swatch per task in its model's colour; and the legend names the colours.
- What ran is drawn solid. What is only planned is drawn with a dashed outline. The task detail says `ran on sonnet · medium` or `planned for sonnet · medium`.
- What ran comes from the task's `running` event (see Orchestrator contract). A task with no such record shows the plan's choice as planned, even when it is done.
- With it off, a chip shows status alone: a done task is filled green.
- A model prddd has no colour for is grey and still named.

### Panes {#prd.viewer.panes}

- A divider sits between the PRD and the spec, between the spec and the stacks, and on the edge of the task detail panel. Dragging one makes the pane beside it wider or narrower. The stacks pane takes the width that is left.
- A divider can be focused and moved with the left and right arrow keys.
- Each pane has a least and a greatest width, so none can be dragged shut or over the others.
- Curves stay attached to their ends while a pane is resized or scrolled. A curve whose end is scrolled out of its pane runs to that pane's top or bottom edge and is drawn faded.
- Widths last until the window is reloaded.

### Task detail {#prd.viewer.task-detail}

Clicking a task, in a spec card or in the stacks, opens its detail in a panel over the right of the window. The panes stay as they were underneath it.

- At the top: the task's ID, title, branch and stack; its status; the model and reasoning it ran on or is planned for; its parent task, or `from main`, and the other tasks it depends on; and the reasons for its gate.
- Its code, without leaving the panel: the task's whole stacked diff, each file under its path, syntax-highlighted as in the code view. A task with no commits says it has no code yet.
- Its commits, each with its subject and short SHA. Clicking one opens the code view on it. "Open in code view" opens the whole task there.
- The agent session of its latest commit: the first prompt and the tool calls, one line each, with a link to the whole session in the code view. A commit with no session says so.
- What it traces to: its PRD sections and list items, which scroll the PRD to them, and its spec sections, which open in the panel. Then the files the plan expects it to touch, its events timeline and its judgments.
- Opening a spec section or another task from the panel adds a step to a trail at its top, and each step goes back to what it names. Escape goes back one step, and closes the panel at the first.

The demo site has no server, so it ships the patches of the commits in its trace and shows code the same way. It ships no sessions.

### What I did today {#prd.viewer.today}

The local viewer has a **Today** view for the current repository. It opens on the person's current calendar day, lets them pick an earlier date, and uses the checkout's configured Git author identity. Each entry describes a requirement change, work on a task, an unlinked commit, or a recorded human gate approval. The view reads the repository and prddd records on demand.

- For authored work, use the Git author timestamp and the viewer's timezone. Read commits reachable from the current checkout, the plan's base branch, and its locally available task branches. Count a commit reached through several refs once. For recorded approvals, use the event timestamp and include an approval only when its actor can be matched to that identity. Show when identity or history is unavailable.
- Compare committed PRD and spec changes with their preceding versions. Use stable IDs to identify added, edited, moved, or removed sections, tagged list items, and done-when statements. Show untagged edits under their enclosing section. Each change links to the commit diff and to its document anchor when available. Include the change even if the spec index and manifest have yet to reflect it.
- Group a day's commits for the same task. Follow the commit trailers and spec links to the PRD requirements and link to the task, its commits, and any recorded session. Show unlinked commits by subject with their diff. A commit is evidence of work on a task. A claim about when a task was verified or landed needs its own timestamped evidence.
- Show an empty state for a day with no matching activity and identify any missing sources that make the recap partial. Hosted activity across PRDs is part of the workspace-wide reporting in `prd.later`.

Done when:

- Draft: Opening Today shows my activity for my local calendar day. Picking yesterday shows yesterday's entries, including a commit I authored yesterday and rebased today. {#prd.viewer.today#v1}
- Draft: After I commit a new PRD section with a draft done-when statement, both changes appear with a link to their commit diff, even before the next plan. An untagged edit appears under its enclosing section. {#prd.viewer.today#v2}
- Draft: Two of my commits for one task appear in one entry with both diffs and its linked PRD requirement, even when multiple branches reach the same commits. A commit without a task link still opens its diff. {#prd.viewer.today#v3}
- Draft: My recorded gate approval shows on the day I approved it. When the actor cannot be matched to me, the view shows that attribution is incomplete. A day with complete history and no matches shows that there was no recorded activity. {#prd.viewer.today#v4}

### Cost on the graph {#prd.viewer.cost}

- In the task detail panel, below model and reasoning and before commits and code, show `Usage and cost` for the linked sessions (see session cost estimates): API-equivalent cost and attributable subscription allowance consumed. Expanding it lists sessions, actual models and reasoning, token categories, billed cost when known, optional allocated subscription cost, pricing sources and estimate coverage. Account-wide allowance is labelled separately. A task with no usage says `Usage unavailable`, not `$0`.
- A task row in a spec card shows a compact estimate beside its model and reasoning, such as `API est. $0.42`. Clicking it opens the task detail's cost breakdown. Selecting the task's chip in the stacks reaches the same details.
- A spec card's header shows the API-equivalent total for its distinct linked tasks, with partial coverage stated when usage or prices are missing. Its breakdown identifies contributing tasks and sessions. Shared sessions contribute only their assigned share; repeated references do not add cost. Cards can overlap, so adding their totals is not a feature total.
- Subscription percentages retain their labels. Only attributable usage contributes to a task or card's percentage, and only within the same allowance and reset window. Never repeat an account-wide percentage as though each task consumed it.
- At narrow widths, move cost to a second line before hiding the task title, model or status. Labels and details work by keyboard and pointer without relying on hover.

Done when:

- A person sees an estimate beside a task's model on a spec card, opens its breakdown in the right-hand panel, and reconciles it with the card header's total.
- A card with one priced task and one task lacking usage shows a partial total and coverage. Multiple references to the same session do not inflate the total.
- Keyboard navigation exposes the same cost details, and narrow panes keep cost labels and task titles readable.

### What depends on what {#prd.viewer.dependencies}

A person reading a section can check, without leaving the PRD, what it waits on and what waits on it. That tells them what has to be done, in what order, and what can be started today. Every answer comes from the index (see relations), the same one that draws the arrows in the stacks, so the two never disagree.

- A section's status line and a list item's annotation end with its links: how many sections it needs and how many need it, such as `needs 3 · needed by 1`. A section with unfinished tasks also says how many of them can start now, such as `2 ready`, or `waiting` when none can.
- Clicking the links opens a list under the heading. It does not pin the section. Clicking again, or Escape, closes it.
- `Needs` lists the sections and items this one needs, each with its status and the pairs of tasks that make the link, such as `t95 needs t94`. `Needed by` lists the ones that need it, the same way.
- `Next` lists this section's unfinished tasks in the order they can be built. The ones that can start now come first. Each of the others names the unfinished tasks it waits on.
- Clicking a section or an item in the list scrolls the PRD to it and marks it. Clicking a task opens the task detail. Hovering an entry lights its tasks in the stacks.
- The list shows direct links. A switch in it shows everything before the section and everything after it instead, in build order.
- The task detail lists the tasks that depend on the task beside the ones it depends on. For a pending task it says whether it can start and, when it cannot, which unfinished tasks it waits on.

Done when:

- On this repo, opening the links of the Fuzzy search section lists Task detail under `Needs` with `t95 needs t94`, and opening the links of Task detail lists Fuzzy search under `Needed by`.
- A section whose unfinished tasks all wait on another section's tasks says `waiting`, its `Next` list names those tasks, and it says `1 ready` once they are done.

### Fuzzy search {#prd.viewer.fuzzy-search}

Search the current feature locally across PRD and spec section titles and IDs, task titles and branch names, then extend it to PRD and spec prose. Search is private to the current viewer window and does not change the documents, task status, pins or other participants' views.

- A toolbar search box shows ranked results with their kind, title and matched field or prose snippet. Matching ignores case, supports abbreviated queries and small typos, and ranks exact matches above fuzzy matches and titles above prose.
- Highlight the matching characters or words in results and in the panes. Distinguish a direct text match from a section or task highlighted only because it belongs to the selected result's chain.
- Arrow keys move through results; Enter selects a result, brings it into view and previews its PRD → spec → task chain. Pointer selection does the same. Selecting a PRD section scrolls the PRD to it. Selecting a spec section or a task makes the first PRD section it traces to the current section until the search is cleared, and scrolls its card, row or chip into view. A spec section that implements no PRD section has no card, so it opens in the detail panel. Clicking a status line still pins, and clicking a task still opens its detail.
- Clearing the query or pressing Escape removes search highlights and results while preserving the pinned section and the detail panel. An empty query restores the ordinary view; a query with no matches says so and leaves the panes usable.
- Prose highlights preserve markdown formatting, links and text selection. Code fences, diagram labels, diffs and session logs are outside this search scope.
- Recompute results when the trace changes; a removed result must not leave a stale highlight. Searching must not reparse both documents on each keystroke.

Ship this in three diffs: matching titles/IDs/branches; search controls, navigation and chain highlighting; then prose snippets and inline highlights. The full feature is complete only after all three.

### Command menu {#prd.viewer.command-menu}

The fastest way around the viewer is the search it already has. The command menu puts that search, and the viewer's own controls, one keystroke away, the way [⌘K](https://github.com/dip/cmdk) does. ⌘K is a React component and the viewer is Effect UI, so the menu rebuilds its behaviour rather than using the package. It ranks with the fuzzy search above, so the menu and the toolbar box never disagree.

- ⌘K on macOS, Ctrl+K elsewhere, opens the menu from anywhere in the viewer and closes it again. So do `/` outside a text field and a click on the toolbar search box, which becomes the menu's trigger. The menu is a dialog over the centre of the window with the query at its top and the results below. It is private to this viewer window.
- With an empty query, the menu lists the commands and the tasks of the current section. As the query is typed, results are grouped under headings in a fixed order: PRD, Spec, Tasks, then Commands. A group with no matches is hidden. Each result shows its kind, its title, the matched text marked and, for a task, its status dot and ID.
- Commands are the controls the viewer already has: models and reasoning on or off, how much of each card shows, folding or unfolding every finished trunk, opening the code view for the current task, and copying a link to what is in view. A command with a keyboard shortcut shows it on the right. A command that does not apply to what is in view is not listed.
- Some results open a page of their own, as ⌘K's nested items do: `Search tasks…`, `Search the PRD…` and `Search the spec…` narrow the menu to one kind and show it as a badge before the query. Backspace in an empty query, or Escape, goes back one page.
- Up and Down move through the results and wrap at the ends. Moving the pointer over a result selects it. The selected result previews its PRD → spec → task chain in the panes behind the menu, as fuzzy search does. Enter, or a click, runs it: a search result closes the menu and does what selecting it in fuzzy search does, and a command closes the menu and runs.
- Escape on the first page closes the menu without changing the panes, and focus returns to where it was. A second Escape after a search result clears the search, as it does today. The detail panel closes on Escape only when the menu is closed.
- The list grows and shrinks with its results, and the menu opens and closes with a short fade and scale; with reduced motion they change at once. A query with no matches says so.
- The menu is an accessible combobox: the query is a combobox, the results a listbox of options, the selected one its active descendant, and focus stays in the dialog while it is open.

Done when, on this repo, ⌘K then `fuzy matchng` and Enter brings the Fuzzy matching spec section and its chain into view; ⌘K, `Search tasks…`, then `t52` and Enter opens t52's stack lit, with its folded segment standing out; Backspace in an empty query returns to the first page; and Escape closes the menu with the panes, pin and detail panel as they were.

### Notes {#prd.viewer.notes}

People and agents leave notes on the document, plan and code: a question about a PRD or spec section, a review finding on a line, a remark on a task. The viewer shows them where they are about. Hosted v1 includes creating threads, replies and resolving discussions; a note does not need an agent session or an implementation task (see Comments and links and Notes in the room).

- A note has a kind (`note` or `review`), an author, a body in markdown, whether it is open or resolved, and an anchor: the deep link to what it is about, such as a PRD passage, a spec section, a task, a commit or a line of a diff.
- Agents and the orchestrator write notes with `prd note`, which stores them in `cairn.db` (see the orchestrator contract). The second-model review of each pull request writes its findings as review notes on the lines they are about.
- A note shows as a marker where it is anchored: beside the passage or the spec section, on the line in the diff, on the task's row and chip with a count of open notes. The task detail lists the task's notes, and each note opens its link.
- A note whose anchor no longer resolves shows in the task detail, or under its section, with the step that is missing (see deep links).
- A resolved note is hidden until a person asks to see resolved notes.
- The judge labels each open note as a question, a blocker, a bug or a nit, and the viewer sorts and badges by it. The note's kind stays the author's, a label never blocks landing, and only a person resolves a person's note.

### Effect UI {#prd.viewer.effect-ui}

The viewer moved from Foldkit 0.x to [Effect UI](https://ui.effect.website/), the frontend Foldkit's authors are building to replace it. Feature work has moved there and Foldkit 0.x gets only critical fixes, so staying meant building on a framework that has stopped growing. Effect UI keeps what the viewer is built from: Schema Models, Messages named for facts, Commands, Subscriptions, Mounts and Scene tests. It adds components that each own their Model and update and re-render alone, a headless component kit and a smaller bundle.

Effect UI is in public preview. It is not on npm, it has no upgrade guide yet, and its APIs will change. prddd is new and has no users to protect, so it moved early and reports what it finds upstream.

The steps below are how it moved. All but one are done: the viewer is one Effect UI component and no Foldkit package is installed. The split into a component per pane is still to do. It waits for an Effect UI build whose Scene tests run a child component, because today a Scene runs only one.

- Effect UI is installed from the snapshot builds its repository publishes for each commit, pinned to one commit for the whole repo. Moving to a newer commit is its own change, checked like any other.
- Effect UI needs a newer `effect` than prddd uses, so every Effect package moves to that version first, in its own change.
- The move starts with a spike: port the switch and the disclosure to Effect UI's kit and one pane to Effect UI, with its Scene tests, and list each Foldkit feature the viewer uses that Effect UI does not have yet. Each gap is worked around in the viewer or reported upstream.
- Then the whole viewer moves as one component with the Model and Messages it has now: the entry point and the address, the Subscriptions, the Commands and the Mounts, then the views pane by pane, each with its Scene tests.
- The viewer looks and behaves the same after the move. Every Scene and Story test that passes before it passes after it, rewritten against Effect UI's test harness with the same clicks and the same checks. No feature is dropped to make the move.
- After the move, the one `update` is split into components that own their state, a pane at a time, so a change in one pane re-renders only that pane.
- When the move is done, nothing imports `foldkit` or `@foldkit/ui`. The Foldkit patch, the Vite plugin and the lint plugin are gone. AGENTS.md, the Effect checklist and the agent sources point at Effect UI, with its source and docs indexed like Effect's and XState's.

Done when:

- Draft: The viewer runs on Effect UI with no Foldkit package installed: nothing in the repo imports `foldkit` or `@foldkit/ui`, and `pnpm check` passes. {#prd.viewer.effect-ui#v1}
- Draft: Every Scene and Story test that passed before the move passes after it, under the same name, with the same clicks and the same checks. {#prd.viewer.effect-ui#v2}
- Draft: The demo at prdtrace.com, opened side by side before and after the move, looks and behaves the same. {#prd.viewer.effect-ui#v3}

## Code view {#prd.code-view}

The reader shows where the work stands. The code view shows the work itself: the code each task changed, beside the agent conversation that changed it. The code view is read-only; hosted document editing and discussion happen in the workspace.

It opens from a task or a commit in the detail panel and fills the window. "Back to the plan" returns to the reader as it was left, with its current section, its pin, its pane widths and the detail panel.

Layout:

- Left: the stacks as a tree. Each stack lists its tasks from the bottom up, with status and gate marker; each task lists its commits; the selected task or commit lists the files it changed as a directory tree. Selecting a task shows its whole diff, selecting a commit shows that commit alone, and selecting a file scrolls the diff to it.
- Middle: the selected task's diff: everything its branch adds on top of its parent, the stacked diff as it is reviewed in its pull request. Selecting one of its commits narrows the diff to that commit. Every file is in one scroll. Files on gated paths come first, labelled with the pattern that gated them.
- Right: the agent session that made the selected commit, or the task's latest commit when the whole task is shown, found through its `Cairn-Session` trailer. Prompts, replies and tool calls in order, each tool call on one line (its name and its file or command) until opened. Redactions show where they were made.

A task's diff runs from the parent of its first commit to its last commit, so it reads the same before and after the branch lands and is deleted.

Code in a diff is syntax-highlighted by its file's language, in the same colours as code blocks in the documents, in both the unified and the split view. A file in a language prddd cannot highlight shows as plain text, with its added and removed lines still marked.

Code and conversation link both ways:

- Each hunk is marked with the turn that wrote it. Clicking the mark scrolls the session to that tool call and opens it.
- Clicking an edit in the session marks the hunks it wrote and scrolls the diff to the first.
- A hunk is matched to the session's file edits by file and by the lines it adds or removes. A line written another way, by a shell command, a formatter or a code generator, matches no edit; its hunk says it is not traced to a turn, and the session is still shown.
- A commit with no session, or with a session prddd cannot read, shows its diff alone and says why.

prddd reads Claude Code session logs first. Other agents' logs come with their adapters.

### Public code from GitHub {#prd.code-view.github}

Where prddd runs without a checkout, it reads a public repository's code from GitHub. The first place is the demo at prdtrace.com: it shows prddd's own repository, which is public, with no room and no sign-in. A hosted room reading a connected public repository will use the same path (see `prd.v2-multiplayer-on-cloudflare.code-and-sessions`); the demo does not wait for rooms.

- The site's Worker answers the same requests as the local server's patch routes, `api/commits/<sha>` and `api/diffs/<base>/<head>`, with the same patches, so the code view fetches code the same way under `prd serve` and on the site. The Worker fetches each patch from GitHub's REST API when it is asked for, so every pushed commit can be read as soon as it is on GitHub. The demo build no longer ships patches as static files.
- A reader needs no GitHub App, GitHub account, sign-in or personal access token.
- Requests to GitHub carry prddd's OAuth app client ID and client secret, server-side. The normal allowance is 5,000 requests per hour per OAuth app, shared by every reader. The secret is an Alchemy config binding the owner manages; it is not in the repo, and it never appears in a browser response or a log. The hosted service does not rely on unauthenticated requests, which GitHub allows only 60 an hour per IP.
- A commit's patch never changes, so the Worker caches each patch by repository and commit IDs and asks GitHub only on a miss. Opening the same diff again costs no request.
- Before it serves a patch, cached or fetched, the Worker checks that the repository is still public, and keeps that answer for at most five minutes. Once a repository is private, no new reader gets its code from the cache; the pane says the code is no longer public.
- The Worker follows GitHub's rate-limit and retry headers. An exhausted limit shows a temporary unavailable state and when to retry, never an empty diff. These are GitHub's normal primary limits, not fixed guarantees; secondary limits still apply. See [GitHub's REST API rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).
- Diffs use the recorded base and head commit IDs, with the same task and commit boundaries as the local code view. A commit GitHub does not have, such as one rebased away before it was pushed, shows as missing. A truncated, oversized or unavailable patch is labelled; a partial diff is never shown as complete.
- Each file and hunk links to the same lines on GitHub at the commit it shows. A task whose branch has a pull request links to it from the task detail and the code view. A commit that has not been pushed shows as not pushed, with no diff and no GitHub link.
- Sessions are not read this way. The demo says it has no sessions.
- GitHub is the only git host read this way.

Done when:

- Draft: On prdtrace.com, signed out, opening a task from prddd's own plan shows its diff fetched from GitHub, and opening the same diff again makes no new request to GitHub. {#prd.code-view.github#v1}
- Draft: Clicking a hunk's GitHub link opens the same lines on github.com at the commit the diff shows. {#prd.code-view.github#v2}
- Draft: When GitHub's rate limit is exhausted, the diff pane says the code is temporarily unavailable and when to retry, instead of showing an empty diff. {#prd.code-view.github#v3}
- Draft: A commit that GitHub does not have shows as missing, and a patch GitHub truncated is labelled incomplete. {#prd.code-view.github#v4}
- Draft: No response the browser receives and no log line holds the OAuth app's client secret. {#prd.code-view.github#v5}

## Terminal view {#prd.terminal}

`prd watch` shows where the run stands without leaving the terminal. It is a second reader of the Trace the viewer reads, the one `prd status --json` prints, and holds no state of its own. This terminal view is read-only: it starts, stops and retries nothing, because the orchestrator runs the tasks and prddd does not. Closing it changes nothing about the run, and any number of terminals and browsers can watch the same repo at once.

It is for hierarchy and status, not for the viewer's curves or its code view. For those it prints the link `prd link` would.

Layout:

- Top line: the feature's name, then counts of tasks by status (pending, running, blocked on a human, failed, done, landed), the cost so far where the events carry it, and the time since the first event.
- Left: the stacks as a tree, each task with its status and gate marker, in the order `prd status` prints them. Tasks waiting on a human are also listed first, above the tree.
- Right: the selected task: its PRD and spec sections, branch and worktree, the model and reasoning level it ran with beside what the plan chose, its attempts with their usage and cost, its events in order, its gate reasons and its commits with their session IDs.
- Bottom line: the keys that apply to the selection.

A terminal too narrow for both panes shows the tree alone, and Enter opens the task in place of it.

### Keys {#prd.terminal.keys}

- Up and down, or `j` and `k`, move the selection. Enter opens the selected task and Escape returns to the tree.
- `/` filters the tree by task ID, title or section ID as it is typed. `f` cycles a status filter.
- `o` opens the selected task in the viewer, at its deep link, when `prd serve` is running; otherwise it shows the link.
- `?` lists the keys. `q` leaves.

A key that does not apply to the selection is not shown and does nothing.

### One model, two views {#prd.terminal.shared}

- The terminal view is built the way the viewer is: a Schema-defined Model, fact-named Messages, one `update` and one `view`. Only `view` knows about the terminal.
- Counts, rollups, tree order and status derivation come from `core`, the same functions the viewer and `prd status` use. Neither interface computes its own.
- It follows `.cairn/` and git the way the viewer's server does, as a Stream of Traces. A change redraws only what changed, and a burst of events is drawn once, not once per event.
- Memory does not grow with the length of the run: it holds the current Trace and the selected task's events, not a log of everything seen.
- After an interruption, such as a sleeping laptop or a rewritten `events.jsonl`, it reads the Trace again from the files. There is nothing to reconcile, because it kept nothing.

### Terminals {#prd.terminal.terminals}

- When stdout is not a terminal, `prd watch` draws nothing, exits with an error and names `prd status --json`. It never prompts.
- It honours `NO_COLOR`, uses colour only beside a symbol or a word that says the same thing, and falls back to ASCII symbols where the terminal does not report UTF-8.
- It redraws on resize.
- On `q`, on Ctrl-C and on a failure it restores the terminal: the main screen, the cursor and the input mode. Its fibers and file watchers live in one Scope that closes on every exit.
- A failure in the terminal view cannot touch the run, since it only reads.

### Rendering library {#prd.terminal.library}

The terminal view is an Effect UI component, like the viewer, drawn by [OpenTUI](https://opentui.com/docs/) through `@effect/ui-opentui`. A spike on December 1, 2026 drew the status tree this way from this repo's Trace, moved the selection with keys, and checked a frame rendered in memory.

- OpenTUI needs Node 26.4 or later with `--experimental-ffi`. prddd requires Node 26.4 or later, the current LTS line, and `prd` starts itself with the flag, so a person never types it and never sees the experimental warning.
- It installs from npm with no build step on macOS, Linux and Windows.
- A test renders the view to memory through OpenTUI's test renderer and asserts on the frame, as the viewer's tests do with `HtmlScene`.

Done when:

- `prd watch` on this repo shows the same statuses and counts as `prd status` and the viewer, and a line appended to `events.jsonl` changes the tree without a key press.
- Every key above is exercised by a test that sends the key to `update` and asserts on the rendered frame, including a key that must be ignored.
- A test renders the same Trace at a wide and a narrow size and gets the two layouts.
- A fixture of several hundred tasks and a burst of several thousand events keeps the selection moving and does not grow memory with the number of events.
- Leaving by `q`, by Ctrl-C and by a thrown defect each restores the terminal and leaves no watcher open.
- `prd watch` piped to a file writes no escape sequence and exits non-zero.
- Draft: On Node 26, running `prd watch` with no flag of the person's own shows the tree, and no experimental warning is printed.

## Mobile app {#prd.mobile}

The phone app is for following a run and answering it away from the desk: where each stack stands, what is waiting on a person, and approving it. It is a third reader of the Trace, after the viewer and the terminal view, and like them it holds no state of its own. It runs natively on iOS and Android, with no WebView.

Reading the plan side by side stays in the browser. The phone does not draw the panes, the curves between sections, the diagrams or the code view, and a link to any of those opens in the browser.

### What it shows {#prd.mobile.screens}

- Runs: each PRD the person can see that has a run, with its counts of tasks by status, as the terminal view's top line has them.
- Waiting on me: the tasks blocked on a human that the person can approve, listed first, above everything else.
- Stacks: the stacks as a list, each task with its status and gate marker, in the order `prd status` prints them.
- Task: the selected task's PRD and spec sections and their statements, its branch, the model and reasoning level it ran with, its attempts with their cost, its events and its gate reasons.
- Section: a PRD or spec section's text, read on its own, with the tasks that build it.

Done when:

- Draft: Opening the app on an iPhone and on an Android phone shows the same task statuses and counts for a run as `prd status` and the viewer. {#prd.mobile.screens#v1}
- Draft: The app looks at home on each phone: legible type, buttons within reach of a thumb, and the system's light and dark modes. <!-- human --> {#prd.mobile.screens#v2}

### Notifications and approvals {#prd.mobile.approvals}

- The phone reaches a run through the hosted workspace the repo reports into (see hosted launch). It needs no network path to the machine running the agents.
- A task that becomes blocked on a human, or fails, sends a push notification to the people who can act on it. Opening the notification opens that task.
- Approving a gate shows the task's statements as the checklist a reviewer sees at a desk, the ones tagged for a person first.
- Approving from the phone is the same approval as `prd approve`: it is recorded with a `human:` actor naming the person, and the orchestrator sees no difference.
- A person who cannot approve a task sees its gate and no button.

Done when:

- Draft: When a task becomes blocked on a human, the person who can approve it gets a notification, and tapping it opens that task. {#prd.mobile.approvals#v1}
- Draft: Approving a gate from the phone moves the task out of `blocked_on_human` as `prd approve` does, and the viewer shows who approved it. {#prd.mobile.approvals#v2}

### Links on the phone {#prd.mobile.links}

- A `prd link` opened on a phone with the app installed opens the app at the deepest step it shows: a task, a stack or a section. A link whose steps go further, to a passage, a diff or a line of code, opens in the browser at the same link.
- "Copy link" in the app copies a link that opens the same place in the viewer.

Done when:

- Draft: A task's link copied in the viewer and opened on the phone opens that task in the app, and a link to a line of its diff opens the browser on that line. {#prd.mobile.links#v1}

### One model, three views {#prd.mobile.shared}

- The app is built the way the viewer is: a Schema-defined Model, fact-named Messages, one `update` and one `view`, as Effect UI components. Only `view` and the platform layers know it is on a phone.
- Counts, rollups, stack order and status derivation come from `core`, the same functions the viewer, the terminal view and `prd status` use.
- What the browser gives the viewer for free is an Effect service with a web layer, a native layer and a test layer: the address and history, the clipboard, notifications, haptics, and scrolling to and focusing an element. Shared code imports no browser or NativeScript module.
- The screens are tested in Node with Effect UI's test harness, tapping what a person taps and asserting on what they see, with no simulator. A build for each platform runs before a release.

### Native host {#prd.mobile.host}

The app runs on [NativeScript](https://nativescript.org/) through [`@nstudio/nativescript-effect-ui`](https://github.com/nstudio/ns-effect-ui). Its `MasonHost` mounts unchanged `Html.component` views and `@effect/ui-kit` components on UIKit and Android views, laid out by MasonKit's flexbox and grid. NativeScript calls each platform's own APIs from TypeScript, so haptics, the clipboard and notifications need no Swift or Kotlin of prddd's own.

It was first published on 27 November 2026 and, as of November 2026, is at version 0.1.1 with one demo app, a beta MasonKit (`1.0.0-beta.135`) and an Effect UI snapshot (`5cb34b2`) other than the one prddd pins (`87a704b`). prddd adopts it as it adopted Effect UI: early, pinned to one version, and reporting what it finds upstream.

- The app and the viewer use the same Effect UI commit. Moving either one to match is its own change.
- React Native Skia and Reanimated are not used. Both need React and React Native, which NativeScript does not run. NativeScript runs JavaScript on the main thread, so motion goes straight to Core Animation and Android's view animator through the host's `motion` module, and drawing goes through [`@nativescript/canvas`](https://github.com/NativeScript/canvas), which gives the browser's Canvas 2D API on native views.
- The work starts with a spike in two parts. First, the app's own screens: a list of stacks, status chips, a task, a dialog and an approve button render and respond on an iPhone simulator and an Android emulator. Second, how far the existing viewer gets: mount it in `MasonHost` with its diagram and diff Mounts stubbed, and list what does not render. Each gap is worked around in prddd or reported upstream.
- What the viewer needs that `MasonHost` does not have, as of November 2026:
  - SVG. `svg`, `path` and the other shapes become empty boxes, so the curves and arrows draw nothing. The spike tries drawing an `svg` element's shapes on a canvas, passing each path's `d` to `Path2D`.
  - Measurement. The curves place themselves with `getBoundingClientRect` and `ResizeObserver`. On native the positions come from MasonKit's layout.
  - Markup from a string. A Mermaid diagram is set with `innerHTML`, which has no native counterpart. It needs an SVG renderer, such as the canvas project's `canvas-svg`.
  - The code view. `@pierre/diffs` renders into the DOM. Its patch parsing carries over and its rendering does not.
  - CSS. The viewer's styles use `position`, `sticky`, `transform`, `transition` and `:hover`, none of which has been checked against MasonKit.
- If the spike finds that `MasonHost` cannot carry the app's screens, the fallback is Effect UI on React Native's renderer through [foldkit-native](https://github.com/goetzrobin/foldkit-native), where Skia and Reanimated work. Its views use a React Native vocabulary, so the screens are written again; the Model, the Messages and `update` are not.

Done when:

- Draft: The spike's screens open on an iPhone simulator and an Android emulator, and tapping approve on a blocked task shows it approved. {#prd.mobile.host#v1}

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

### Composing links {#prd.deep-links.composing}

- A link is a list of steps, read left to right. Opening it does what a person would do clicking each step in turn: the PRD scrolls to the passage and pins its section, the spec section opens, the task detail opens with each step on its trail, and the code view opens on the line.
- The address bar always holds the link to what is on screen, so copying the address copies the link. Each step is a browser history entry: Back goes back one step, like Escape in the detail panel.
- Every step has "Copy link", which copies the whole path up to it. Each thing in the viewer can also be copied alone.
- A link to a line in a task's diff records the commit it was copied at, so it opens on the same code after more commits land.
- A link carries what was opened, not how the window looked: pane widths, the models switch, the cards' detail and a search stay with each viewer.
- A link's trace steps use the same syntax locally and in the hosted viewer. The enclosing project/document mapping determines which plan they address; a link to a customer's PRD never resolves to the demo merely because the section IDs match.
- Links are the viewer's routes. One definition both reads a link and writes it, so a link the viewer copies always opens on the same steps, and every ID in it is decoded through its contract schema.
- Opening a link in a new window loads everything its steps need, the same as clicking through them: the patches for a diff and the session for a turn.

### Links that no longer resolve {#prd.deep-links.missing}

- Authorization is checked before resolving or describing a protected target. An unauthorized link shows a non-revealing unavailable state without private titles, excerpts or revision metadata.
- A link opens as far as it resolves and says which step is missing and why: the section was deleted, the passage was edited, the task is gone, or the file is not in that diff. It never opens a blank window.
- A passage that no longer matches opens its section and says the passage changed.

### Links from agents {#prd.deep-links.agents}

- `prd link` prints the link to a section, a passage, a task, a commit, a file or a line, and composes them in the order given, such as `prd link prd.code-view t74 --file packages/cli/src/api.ts --line 40`.
- Agents and the orchestrator put these links in pull requests, gate notices and board posts, so a person lands on the exact place a message is about.

## Documentation {#prd.docs}

prddd has a docs site for the person setting it up in a repo and for the agents working there. It sits beside the demo on `prdtrace.com`.

This section is written ahead of its spec on purpose. It is the first section `prd plan` plans on this repo (see planning again): nobody writes its spec sections or tasks by hand.

- It covers getting started (from `prd init` to a landed stack), every CLI command, the files in `.cairn/`, and how planning, judging and gates work.
- The CLI reference is built from the command definitions in `packages/cli`, and the file formats from the schemas in `packages/contract`. A command or a field added there shows up in the docs without editing a page, and a page that names a command that no longer exists fails the build.
- A picture of the viewer is the viewer: a page shows a sample plan in the real reader and stacks, not a screenshot, so it never goes out of date.
- Pages are markdown. The site is an Effect UI app, prerendered to static pages, with search across every page, and is deployed by `apps/site` like the demo.

## Implementation in Effect {#prd.implementation-in-effect}

The CLI and local server are written in Effect, so every side effect is a typed service that tests can swap out.

- Schemas: manifest, events, config, and commit trailers are Effect Schema definitions. Every file read from `.cairn/` is decoded through them, and failures are typed errors naming the bad field.
- Services as Layers: `Git` (branches, log, trailers), `TraceStore` (`cairn.db`), `Planner` (model calls that write the spec and tasks), `Judge` (decision-model calls that judge them), `Orchestrator` (adapter to the user's runner), `Redactor`, and `Clock`.
- Models: two kinds, each behind an `effect/ai` service. A language model writes (`LanguageModel`, for `Planner`); a decision model judges (`DecisionModel`, for `Judge`). Swapping a provider changes one Layer. API-backed Layers accept gateway endpoints and authentication, with Cloudflare AI Gateway as the preferred route and direct provider access as an explicitly configured fallback (see Cloudflare AI Gateway requirements in `prd.judging-the-plan.gateway`).
- Configuration: each entrypoint reads the environment through one typed service, built from a shared base that each package extends. Secrets are redacted values in it. An Alchemy deploy reads the same definition its Worker runs with, so the deploy and the service cannot disagree about what is required. The pattern is Harry Solovay's, from [Advanced Effect Design Patterns at Effect Miami 3](https://youtu.be/_tSGby_q890?t=1772), from 29:32, in its chapter "Shared configuration".
- Composition: one composition root per entrypoint (CLI, server). Live Layers in production; test Layers (fake git, in-memory SQLite, scripted planner, scripted judge) in tests.
- Tests: `@effect/vitest` with `it.effect` and `it.layer`. Status derivation, gate detection, and lint run against test Layers with no real repo. Machines are also the models the code around them is tested against (see Model-based testing).
- Viewer: Effect UI. Interaction logic (selection, chain highlighting, detail panel state) lives in the pure update function and is unit tested without a render loop. Rendering only draws.

### Model-based testing {#prd.implementation-in-effect.model-based-testing}

A machine says what a piece of prddd must do, so it also tests the code that does it. `@xstate/test` generates sequences of events from the machine, sends each sequence to the machine and to the implementation, and fails when the two disagree. It shrinks a failure to the shortest sequence it finds.

- The model and the implementation are separate code. A machine checked against a table of itself proves nothing new. When the implementation runs the machine, as the presence server runs the room machine, the test checks what the implementation adds around it.
- Events come from the contract's schemas, as the inputs of the other property tests do.
- Every run asserts coverage: each transition of the model is taken, so a test cannot pass by never reaching a state.
- A failure is saved as a fixture, committed, and replayed as a regression test.
- A pure function, such as stack order or rollup, keeps its property tests. Only behaviour that responds to events gets a model.

What is tested against a model, in this order:

1. The presence server against the room machine. Real clients join, move and leave over the socket, and the room every participant receives matches the machine's participants.
2. The viewer's interactions against machines written for them: the task detail trail, pinning in the reader, and the dividers' keys. The implementation is the viewer's `update`, so the test needs no render loop.
3. Status derivation against a model of what the orchestrator writes and what git shows. Derivation's inputs are report lines and commits, not the task machine's events, and its work is the mapping between them, so its model is written over those inputs.

## Contract package {#prd.contract-package}

`@prddd/contract` is the single source of truth for everything an orchestrator reads or writes, and it must work from plain JavaScript.

- Effect Schema definitions for manifest, events, config, trailers, and judgments.
- Generated JSON Schema files, so any language can validate `.cairn/` files.
- Plain JS entry points: `parseManifest(json)`, `parseEvent(line)`, `formatTrailers(task)`. Each returns a result or throws an error naming the bad field. Callers need no Effect knowledge.
- Shipped `.d.ts` types, so JS users get editor autocomplete and checked JSDoc.
- A `version` field on every file, with migrations in the package, so old manifests keep loading.

Adapters for Claude subagents, Pi, and plain shell scripts import only this package.

## Acceptance criteria {#prd.acceptance-criteria}

Use [Product priorities, in order](#prd.goal.priorities) to decide what to build next. The criteria below describe local planning and tracing across milestones. [Launch acceptance](#prd.launch.acceptance) defines the gates for the later hosted release.

- Running `prd init`, `prd plan`, and the orchestrator on a real RinkSide feature produces a manifest with at least three stacked tasks.
- Every commit on those branches has prddd trailers, including a `Cairn-Session` ID that resolves to a redacted session in `cairn.db`.
- A task touching a migrations path is gated and its children do not start until it is approved.
- Breaking the presence server's broadcast, or Escape in the task detail panel, fails a model-based test that prints the shortest event sequence that shows the break.
- Opening a task in the code view shows its whole stacked diff with syntax-highlighted code, and each of its commits can be shown alone.
- Fuzzy search finds abbreviated and mistyped titles and prose, marks the matched text, and brings the selected result and its chain into view; clearing it preserves the pinned section and the detail panel.
- ⌘K opens the command menu from anywhere in the viewer; its results match the toolbar search's, a nested page narrows them to one kind, and every result and command can be reached and run from the keyboard alone.
- The viewer shows correct status for every PRD section, and a PRD section's commits are two clicks or fewer from it.
- In “View stacks”, scrolling the PRD changes the spec cards and the lit stacks to the section at the top of the pane, and a pinned section stays current while the PRD scrolls.
- In the stacks pane every parent link is a solid arrow, and a task's dependencies on other stacks show as dashed arrows only while it is hovered, focused or selected.
- With models and reasoning on, every task shows the model and reasoning it ran with, or the plan's choice marked as planned; with it off, none shows.
- Opening a task shows its code in the detail panel without leaving the plan.
- `prd lint` catches an orphaned section ID and an unmapped PRD section.
- Each command in the CLI section of this repo's PRD shows its own status and task count in the viewer, and `prd lint` reports a list item with an ID that no spec section names.
- With no API key set and Claude Code signed in, `prd plan` on a new PRD writes a spec, stops for review, and after a yes writes a manifest that passes `prd lint`.
- Adding a section to this repo's PRD and running `prd plan` adds spec sections and tasks for it and changes no task that was already in the manifest.
- After `prd plan`, the stack diagram in `.cairn/stacks.md` shows every task in the plan, and `spec.md` holds no diagram of the stacks.
- A drafted task judged too large is broken down before the plan is printed, and the plan output says so.
- A task's model is changed only when the configured judge is validated for automatic routing, meets its provider-specific threshold and selects an eligible model and reasoning setting; otherwise the planner's choice stands and the recommendation is advisory or reported as `unsure`.
- A judgment on a task that has since changed shows as stale.
- With no `TYPESAFE_API_KEY`, `prd plan` still writes the manifest and says that judging was skipped.
- In the code view, a hunk an agent wrote with its edit tools reaches the tool call that wrote it in one click, and a hunk written another way says it is not traced.
- A link copied after opening a PRD passage, then a spec section, then a line of a task's stacked diff opens in a new window on the same passage, the same trail and the same line, and Back walks the trail one step at a time.
- A link to a passage still opens on it after an edit elsewhere in the PRD; after its passage is edited it opens on the section and says the passage changed.
- Writing a link for any list of steps and reading it back gives the same steps, property tested over generated steps.
- A review an agent writes with `prd note` on a line of a task's diff shows on that line in the code view and in the task detail, and its link opens there.
- A command added to the CLI appears in the docs reference without a docs edit, and a docs page that names a removed command fails the build.
- The spec sections and tasks for the docs were written by `prd plan`, not by hand.
- Two parallel tasks planned against the same source file score higher than two that share only a generated file, and the plan output names the file.
- With one task running and two ready, where only the first ready task shares files with the running one, the orchestrator starts the second.
- When two running tasks change the same file, both agents are told the other task and the file, and the viewer shows the message and the order chosen.
- Every conflict a restack hits is recorded with the score its pair had.
- A task that failed verification once and passed on its second attempt counts as one verified task carrying the cost of both attempts, and not as a first-pass success.
- With at least five finished tasks in a category for each of two eligible models, `prd plan` recommends the one with the lower cost per verified task that meets the thresholds, and the plan output names the metrics and task counts it used; with fewer, it says the choice has no history.
- With `routing.adaptive` off, a recommendation from history is recorded and shown but changes no task's model.
- An attempt that failed for `infra` adds its cost to the task and does not lower its model's first-pass rate.
- An attempt run on a subscription appears in `prd stats` with its tokens, is left out of cost, and the report says how many attempts it left out.
- A PRD section's links list the sections it needs and the sections that need it, each with the tasks that make the link, and its unfinished tasks in an order they can be built with the ones that can start now first.
- `prd lint`, `prd status` and the viewer give the same answer to what a task waits on, property tested over generated manifests, and a cycle in what tasks need fails `prd lint` with its tasks named.

## Original local build order {#prd.one-day-build-order}

This is the historical local MVP sequence, not a duration estimate or release checklist for the hosted product. The hosted launch adds workspace/document identity, membership and access, discussion and revisions, sharing and live progress, then paid-plan operation and onboarding. Its acceptance criteria are above.

1. Section ID parser and `prd ids` (1h).
2. Manifest schema, `prd plan` prompt, and `prd lint` (2h).
3. Judging: questions, verdicts, `prd judge` (1h).
4. Orchestrator contract: events, trailers, session IDs in `cairn.db`, redaction (2h).
5. Status derivation from events and git (1h).
6. Viewer: three columns, badges, curves, detail panel, judgment markers (3h).
7. Fuzzy search follow-up: title/ID/branch matching, search navigation and chain highlighting, then prose search and inline marks (roughly 2–3 engineering days including verification; separate from the original one-day baseline).
8. Reader follow-up: the PRD pane and its current section, spec cards, the stacks as chips, curves between the panes, models and reasoning, resizable panes and code in the task detail, then removing the canvas (separate from the original one-day baseline).
9. Dogfood on one RinkSide feature and fix what breaks (1h).

## v2: diverging state {#prd.v2-diverging-state}

Launch already preserves content revisions, rejects stale saves and shows live agent progress. This later extension adds simultaneous text editing, automatic offline merging, document branching and automated handling of plans whose PRD moves mid-stack. Each kind of state gets the strategy that fits it.

| State                                                | Strategy                              | Why                                                                                               |
| ---------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| PRD and spec prose                                   | Loro CRDT                             | Human and agent edits land concurrently and must merge without conflicts                          |
| Section IDs                                          | Loro marks on the text                | IDs must survive concurrent edits around them                                                     |
| Events, task status, leases, notes and agent notices | Effect `EventLog`, one store per room | One writer per task, so status is a projection of ordered events, not a merge (see the event log) |
| Presence                                             | Ephemeral, on the presence socket     | Cursors and heartbeats are never persisted                                                        |

Yjs stays an option for the editor if Loro's bindings fall short. Strategies can coexist per field.

### Versioning and branching {#prd.v2-diverging-state.versioning-and-branching}

- Launch content revision identities remain stable. The later Loro representation maps its versions to those revisions; the manifest's source revision identifies the PRD it was planned from rather than reusing the file-format version.
- Draft PRD changes happen on a Loro fork and merge back when approved, mirroring how the stack works in git.

### Rebase flow {#prd.v2-diverging-state.rebase-flow}

When the PRD head moves past `manifest.prdVersion`:

1. Diff the two versions by section ID: changed, added, removed.
2. Mark linked tasks `stale` (new status) and show their chains as stale in the viewer.
3. Re-plan tasks that have not started.
4. For landed tasks, create follow-up tasks instead of rewriting history.
5. Restack only the affected branches and their dependents. Untouched branches keep their commits.
6. Update `prdVersion` once the stack is consistent.

### v2 acceptance criteria {#prd.v2-diverging-state.v2-acceptance-criteria}

- A human editing a section while an agent writes its status loses neither change.
- Clients that edit text offline converge on reconnect with no lost edits, property tested with random edits and partitions; this is a later capability beyond launch save-conflict handling.
- Editing one PRD section mid-stack marks only that section's chain stale.
- A rebase restacks only the affected branches.

## Hosted collaboration on Cloudflare {#prd.v2-multiplayer-on-cloudflare}

A PRD and its associated spec and stack live in a shared room within a workspace. Launch includes authenticated membership, whole-PRD guest access, comments, accepted revisions and live agent progress. Simultaneous text editing and offline merges remain later work. Code and sessions stay in the team's git remote; the room holds document history, discussion, statuses and presence, and fetches an authorized diff or session only to show it (see Code and sessions in the room). Existing section IDs retain their `v2` names so links survive this scope change.

### Architecture {#prd.v2-multiplayer-on-cloudflare.architecture}

- A shared Worker application handles auth, workspace/document APIs and billing. Workspaces do not each require their own application deployment. The Effect UI frontend loads customer data from those APIs; serving the bundled demo alone is not the hosted service.
- One [Durable Object](https://developers.cloudflare.com/durable-objects/) per PRD room accepts revision-checked edits and ordered events, and sends authorized updates over [hibernatable WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/). Later collaborative text editing can add [Loro](https://loro.dev/) without changing document ownership or access boundaries.
- Storage: each room's Durable Object SQLite owns document revisions, comments/replies, anchors and its event log. [R2](https://developers.cloudflare.com/r2/) holds large snapshots and files attached to notes, referenced by the room. Shared [D1](https://developers.cloudflare.com/d1/) holds accounts, workspace membership/invitations, the PRD directory, access grants and hosted billing metadata. These are distinct stores with explicit authority; none holds code or a session log (see Code and sessions in the room).
- Schema: the hosted tables are declared once, in TypeScript, with [Drizzle](https://orm.drizzle.team/): one schema for D1, including the tables Better Auth needs, and one for a room's SQLite. Those two files are the only description of the tables, so a person reads every model in one place. The hand-written SQL migrations they replace are deleted; nothing has launched, so the existing databases are dropped and created again from the schema.
- Tables and the contract: the two do different jobs, and neither repeats the other. The contract's schemas describe what crosses a boundary, an API request or reply, a room message, a `.cairn` file, and they run in the viewer and the CLI, where there is no database; they stay. The schemas the hosted code wrote only to give a query's rows a type are deleted, since Drizzle infers a row from its table. A column that holds a contract type, such as a workspace ID, takes that type from the contract, so no type is written a second time. Where a row has to be checked at run time, its schema is generated from the table with Drizzle's [`effect-schema`](https://orm.drizzle.team/docs/effect-schema), with the contract's schema given for such a column.
- Migrations: a migration is generated from a change to a schema with `drizzle-kit generate`, read and committed. No migration is written by hand. Alchemy applies the committed D1 migrations on deploy, and a room applies its own before it handles its first call.
- Queries: D1 and a room's SQLite are queried through Alchemy's Drizzle clients for [D1](https://alchemy.run/sql/drizzle/d1/) and Durable Objects, which run on the Effect SQL clients the Worker and the room already use. A query is an Effect with a typed error, and its row type comes from the schema; no row is given a type by hand. A query that names a table or a column the schema does not have fails the type check, so a rename breaks `pnpm check` and not production. SQL the builder cannot express is written with Drizzle's `sql` tag, in the same client. A query on a workspace-owned D1 table that does not filter by workspace is refused before it runs, so a forgotten filter cannot show one workspace's rows to another; the hosted data layer enforces that rule itself. Drizzle and `drizzle-kit` are release candidates, so their versions are pinned exactly.
- Statuses and leases are events written through the room's Durable Object, and its sequence orders them (see the event log).
- Local bridge: `prd connect` maps a repo's `.cairn/` to a specific workspace and PRD room. It sends authorized events, commit SHAs and session IDs and synchronizes document revisions with markdown. A conflicting local/hosted revision is reported with the local draft preserved; reconnecting does not silently replace either side.
- Offline: the local viewer still works on local files. Automatic offline text merging is a later extension; launch reconnects by fetching authoritative state and submitting changes against their expected revision.
- Deploy: Worker, Durable Object namespace, R2 bucket, D1 database, email delivery and the Effect UI site are defined in [Alchemy](https://alchemy.run/). Authentication secrets survive deployments; OAuth, billing and other service credentials remain server-side. Users' local model keys never reach the hosted server.

### Event log {#prd.v2-multiplayer-on-cloudflare.event-log}

A room durably orders its accepted events behind a prddd Effect service. Effect's `EventLog` ([`effect/eventlog`](https://github.com/Effect-TS/effect/tree/main/packages/effect/src/eventlog)) is a candidate implementation subject to the spike below, not a prerequisite for launching comments and progress.

- The events are the contract's schemas: task status changes, leases, gate approvals, conflict holds and the orchestrator's notices to agents. Task status, the viewer's trace and the conflict scores are handlers that project them.
- Each room is one store. Each human and each agent is its own identity, and the server checks every write against it: a gate approval from an agent is refused, and only the orchestrator writes notices to agents.
- The room runs the unencrypted server, so it can run handlers, enforce those rules and score conflicts. Its entries live in the Durable Object's SQLite.
- Launch clients resynchronize committed state on reconnect and use stable event IDs so retrying does not duplicate an accepted operation. The server's sequence orders a room's events; no client's clock decides. Writable offline journals and automatic reconciliation are later extensions, and replayed writes must still pass current permissions.
- `.cairn/events.jsonl` stays the orchestrator's interface (see orchestrator contract). `prd connect` writes each new line into the room's log, and `prd serve` reads the same events without a room.
- `EventLog` is marked unstable. prddd reaches it through one service of its own, so an Effect upgrade that changes it touches one module.
- Document bodies live in revision storage; events may reference their revision IDs. Presence is ephemeral rather than durable document history. Later Loro updates remain separate from task-status events.

A spike proves the fit before choosing that event-log implementation: one Durable Object running the event-log server on its own SQLite, with a browser client and a CLI client. If it misses the latency target or loses events when the Object hibernates, use a room-owned durable event store behind the same service. Comment durability, ordering, retry deduplication and reconnect behavior remain required whichever implementation is chosen.

### Notes in the room {#prd.v2-multiplayer-on-cloudflare.notes}

Launch rooms support the threads, replies and resolution described in Comments and links. Discussion can exist before a spec, task or agent session.

- Discussion operations are persisted by the room. Concurrent replies have distinct identities; a conflicting edit to one comment is refused without losing the draft. An event log alone does not merge concurrent comment fields.
- A passage anchor holds its section, quoted text and source revision; other anchors use deep links. Missing or changed text leaves the discussion accessible with an explanation. Following text through concurrent Loro edits is later work.
- A note's author is its writer's identity. An agent may resolve its own notes; only a human resolves a human's note.
- Files attached to a note, such as a screenshot, are stored in R2.
- `prd connect` sends the notes in `cairn.db` to the room, and pulls the room's notes back.

### Presence {#prd.v2-multiplayer-on-cloudflare.presence}

Presence is ephemeral and never persisted. At launch it identifies participants, their reading/focus location and agent activity. The richer caret and Loro cursor example below belongs to the later simultaneous-editing extension:

```json
{
  "actorId": "agent:t2",
  "kind": "agent",
  "name": "sonnet · 02-api",
  "cursor": { "sectionId": "spec.persist.api", "anchor": "loro-cursor" },
  "focus": { "taskId": "t2", "file": "src/api/views.ts" },
  "state": "editing",
  "heartbeatAt": 1763766000
}
```

- Humans: at launch, their name beside the PRD section they are reading. Text carets and selections shared during simultaneous editing are later work.
- Agents: a labeled caret on the section they work from, a pulse on their stack node, and the file they are in. Agent presence comes from orchestrator events, so agents need no browser.
- Heartbeats: every 5 s. Three missed marks the actor away. A lost presence connection does not itself authorize a second agent to execute the task; task and lease changes follow the authoritative execution policy.

### Accounts {#prd.v2-multiplayer-on-cloudflare.accounts}

A person signs in to the application and owns or joins workspaces. The room receives their authenticated identity and authorized document access. Public PRD reading requires no account; commenting, editing and private access do. The managed and self-hosted team applications use the same account model. Local single-user `prd serve` remains independent of hosted sign-in.

- Sign-in is [Better Auth](https://www.better-auth.com/), run in the application's Worker through [Alchemy's Better Auth integration](https://alchemy.run/better-auth/what-is-better-auth/). Its users, linked accounts, sessions and one-time tokens live in [D1](https://alchemy.run/better-auth/databases/cloudflare-d1/). Its organization membership/invitation model maps to workspaces; whole-PRD guest grants and content permissions belong to prddd's policy service. OAuth apps, email delivery, managed billing and optional GitHub App credentials are configured by the operator.
- Four ways in, none with a password: [GitHub](https://www.better-auth.com/docs/authentication/github), [Google](https://www.better-auth.com/docs/authentication/google), [Cloudflare](https://www.better-auth.com/docs/authentication/cloudflare), and a [magic link](https://www.better-auth.com/docs/plugins/magic-link) sent by email. A link works once and expires after five minutes.
- Signing in with Cloudflare asks only to read the person's user details. It gives prddd no access to their Cloudflare account; connecting an account to hold a workspace's data is a separate grant (see Later). prddd's Cloudflare OAuth client is public, which Cloudflare allows once the client's domain is verified.
- Magic links are sent with [Cloudflare Email Service](https://developers.cloudflare.com/email-service/), from a sending subdomain of the site's domain, through Alchemy's `Cloudflare.Email.Send` binding. Email Service is in beta; if it cannot send to any address, a transactional email provider takes its place behind the same service.
- One person is one user. A sign-in joins the user that already has its email when the provider has confirmed that email ([account linking](https://www.better-auth.com/docs/concepts/users-accounts)), so GitHub, Google, Cloudflare and a magic link to the same address reach the same user. No provider is trusted to link an email it has not confirmed. Cloudflare does not say whether it has confirmed an email, so the first sign-in with a Cloudflare account sends a link to its address and signs no one in. Following the link in the browser that started the sign-in signs the person in and joins the Cloudflare account to that address's user, or makes one; in any other browser it does neither.
- A profile is the name, email and picture the first sign-in brings. There is no profile page. A person's cursor color comes from their user ID.
- `prd connect` signs in once through the browser with [device authorization](https://www.better-auth.com/docs/plugins/device-authorization) and keeps the session on the person's machine.
- The OAuth client secrets are Alchemy config bindings. None is in the repo.

Done when:

- Draft: Signing in with Cloudflare for the first time, with the address of someone who signed up through GitHub, signs no one in and sends a link to that address; following the link opens that person's workspaces, and their next Cloudflare sign-in goes straight in. {#prd.v2-multiplayer-on-cloudflare.accounts#v1}
- Draft: Signing in with Cloudflare, the consent screen asks only to read the person's user details and for no access to their Cloudflare accounts. {#prd.v2-multiplayer-on-cloudflare.accounts#v2}

### Permissions {#prd.v2-multiplayer-on-cloudflare.permissions}

- A focused Effect policy service decides whether an authenticated human, delegated agent or anonymous public reader may perform an action on a workspace, PRD or related resource. Rules use simple roles, workspace membership and explicit whole-document grants, and deny access unless a rule permits it. A generic policy language or a separate SpiceDB deployment is not required for launch.
- The same rules govern HTTP requests, document operations, comment/history reads and writes, search and live subscriptions. A private room has no shared token that substitutes for membership. Subscription entitlements are separate from authorization.
- The server establishes whether a writer is a human or an agent; a client-supplied presence kind never determines authority. Each registered agent has a credential scoped to its assigned resources/actions and records the person it acts for. The local bridge keeps agent credentials separate from the human sign-in and does not expose human approval operations through agent tools.
- Gate approvals are accepted only from authorized human identities and record both the user and the reviewed inputs. Agent credentials cannot approve a gate even when the delegating user can. This does not claim to isolate a human's credentials from arbitrary software already able to read that person's machine.
- Membership and grant changes invalidate subsequent protected access across Worker and room operations, including established sockets. Authorization caches must not keep a revoked grant effective. Permission checks and protected writes have a defined ordering so a stale decision cannot authorize a later operation after revocation.

### Code and sessions in the room {#prd.v2-multiplayer-on-cloudflare.code-and-sessions}

A team wants to see what each person's agents did: the diff of a task and the session that wrote it. Some of the people looking have no checkout, no git and no GitHub seat, only a browser. The room shows them both and keeps no copy of private code or of sessions. Code and sessions live in the team's own git remote, and the room holds the pointers to them.

Where they live:

- A diff is never stored. It is computed from the task's commits, as in v1.
- Once a repo is connected to a room, `prd session put` also pushes the redacted session to the git remote, under a ref of its own: `refs/cairn/sessions/<session ID>`. A clone or a fetch does not bring these refs down unless asked, so no checkout grows. `cairn.db` stays each machine's own store.
- A session that fails redaction is neither stored nor pushed, as in v1. `sessions.share: false` in `.cairn/config.json` keeps every log on the machine that made it; the room then shows that the session exists and that it was not shared.
- Redaction is best effort, and a pushed session can be read by everyone who can read the repo. A secret it missed is then shared with all of them. `prd session put` prints the redaction counts before it pushes, as it does before it stores.
- `prd session unshare <session ID>` deletes the session's ref from the remote, and the room then shows the session as not shared. It cannot take the log back from a clone that already fetched it, so it says that the secret still has to be rotated.
- `prd connect` records the repo's remote in the room. The room holds each session's ID, task, commit and redaction counts, and never its log.

How the viewer gets them depends on where it runs:

- The local viewer, from `prd serve`, reads the checkout and `cairn.db` as in v1. It fetches a teammate's session from the remote with the machine's own git credentials.
- The hosted viewer has no checkout to read. For a public GitHub repository, the room's Worker reads code as `prd.code-view.github` describes, without requiring an App installation, a GitHub sign-in or a personal access token from the reader. prddd's document and code/session permissions still apply; anonymous PRD reading alone does not grant transcript access. Publicly available shared sessions use the same fetching path only when authorized for that audience.
- Public API requests are authenticated server-side by default. When a person has signed in with GitHub and prddd has a valid OAuth access token, the Worker uses that token: the normal REST allowance is 5,000 requests per hour per user, shared with other requests made on that user's behalf. Signing in alone does not raise the limit; the API request must carry the token.
- For people signed in through Google or email, anonymous readers authorized for the public material, or anyone without a usable GitHub user token, the Worker uses prddd's OAuth app credentials, as `prd.code-view.github` describes. This grants no private repository access. User access tokens, like the OAuth app secret, stay server-side and never appear in browser responses or logs.
- For a private repository, showing code is optional. The team installs a GitHub App on its personal account or organisation and grants access to selected repositories, with read-only Contents permission and GitHub's required Metadata permission. Connecting one of those repositories to a room explicitly enables its code access; signing in with GitHub alone does not grant it.
- The Worker uses short-lived installation access tokens scoped to the connected repository. The App's private key and tokens never reach the browser. It passes fetched code and sessions to the browser and writes them to no storage and no log.
- When a person opens a private diff or session without the required installation or repository access, the pane explains what is missing and offers to install the App or update its repository selection. A person who cannot install it on the organisation is sent to GitHub's request to an owner; prddd shows access as pending until GitHub grants it.
- The App's webhooks tell the room when access changes: an installation created, deleted, suspended or unsuspended, repositories added to or removed from its selection, and an owner granting a request. The Worker checks each delivery's signature with the App's webhook secret and refuses one that does not match. A webhook only changes what the room shows about access. Every read still asks GitHub with a fresh installation token, so a late or lost delivery never grants access that GitHub has taken away.
- Private reads follow the same rules as public ones in `prd.code-view.github`: GitHub's rate limits and retry headers, with an exhausted limit shown as temporarily unavailable rather than as an empty diff or an installation requirement; the recorded base and head commits, with a missing commit or an incomplete patch labelled; and links to GitHub for each file, hunk and pull request. GitHub decides who can open a link into a private repository. Enterprise allowances can differ. A private patch is never cached.
- The PRD, the spec, statuses, notes and presence need no App.

Who sees them:

- Public repository code needs no per-member GitHub authorization, but prddd still checks the requested resource's visibility. For private repositories, code and sessions are shown by default only to authorized collaborators whose GitHub account can read the repo, checked with GitHub when they open one.
- The person who connected the private repo, with authority to manage its sharing, can explicitly open code and sessions to the PRD's authorized collaborators, after being told which members and guests receive access even without repository access. Anonymous public readers are not included by that grant. This is how an invited person with no GitHub seat sees them.
- A member who may not see them still sees every status, and the pane says why the code is hidden.

What prddd can read:

- PRDs, specs, revisions, notes, statuses and events are stored in the room, and attachments or large snapshots may be in R2, so the hosted service can read that content at rest. D1 holds account, workspace, access and billing metadata. Code and session logs remain excluded from those stores. Cloudflare encrypts stored data at rest, and a team on the hosted service is offered a data processing agreement.
- Code and sessions pass through the room's Worker on the way to the browser, so the hosted room could read them in passing. It keeps no private code and no session; public patches are cached as `prd.code-view.github` describes. Disconnecting a private repository, removing it from the installation, or uninstalling or suspending the App stops subsequent private code and session reads. Content already delivered to a browser cannot be taken back. Public repositories remain readable through the public API.
- A team that accepts neither runs the room in its own Cloudflare account with `alchemy deploy`, with a GitHub App it registered itself. prddd's hosted service then never sees the repo.
- The App's ID and private key are Alchemy config bindings, like the OAuth client secrets. None is in the repo.
- GitHub is the only git host the hosted viewer reads at first.

A spike proves the fit before this is built: from a Worker, the App reads a commit's patch and a 20 MB session under `refs/cairn/sessions/` through GitHub's API. If GitHub will not serve those refs, sessions go on one branch, `cairn/sessions`, that no stack is built on, and the rest stands.

[Janitor](https://github.com/Effect-TS/janitor), the Effect team's GitHub App on Cloudflare, does much of this with Effect: the App's JWT and installation tokens in a Worker, webhook signatures, and one rate budget shared by every Worker and Durable Object. Read it before building this. It has no license, so learn from it and do not copy it.

Done when:

- A signed-in room member with no checkout or GitHub account opens a task from a public repository and sees its diff without installing an App.
- Public diff requests use a valid GitHub user OAuth token when available, and otherwise the server's OAuth app credentials, including for Google and email sign-ins. Neither credential reaches the browser or logs; exhausted budgets show when to retry.
- A person who signs in to a room in a browser, on a machine with no checkout, opens a private task and sees its diff and shared agent session once the team enables access through the App and the person meets the room's code permissions.
- Before the App is installed for a private repository, the same person reads the PRD and the spec and sees every status, and the diff pane says the App is not installed and offers to install it or to ask an owner.
- A session written on one person's machine opens in a teammate's local viewer.
- A member whose GitHub account cannot read the private repo sees statuses and is told why the code is hidden, until the person who connected the repo opens code to every member.
- After the App is uninstalled or its repository access is removed, new private diff requests are denied with an explanation and a way to reconnect; public diffs still work without the App.
- A public repository becoming private stops unauthenticated code access and offers the private-repository connection flow without exposing previously fetched code to new readers.
- A rate-limited request or an incomplete GitHub patch shows its specific limitation and never appears as a complete, empty diff.
- After `prd session unshare` on a shared session, a teammate's viewer and the room both show it as not shared, and the command says to rotate any secret the log held.
- Draft: After the App is uninstalled in GitHub's settings, the room shows the repository as disconnected without anyone opening a diff, and a new private diff request is refused with a way to reconnect.

### Multiplayer acceptance criteria {#prd.v2-multiplayer-on-cloudflare.multiplayer-acceptance-criteria}

- Two humans and one agent see authorized committed comments, presence and task updates in under 250 ms p95 within one region; this does not require simultaneous prose editing.
- Killing an agent process marks it away within 15 s without granting another agent execution authority through presence alone.
- A gate approval from an agent identity is rejected, whatever the client says it is.
- A stale document save is refused with its draft preserved. Reconnecting clients load committed state, and retrying an accepted event does not duplicate it. Automatic offline text convergence belongs to the later diverging-state acceptance criteria.
- `alchemy deploy` brings up a working room from an empty Cloudflare account, given the GitHub, Google and Cloudflare OAuth client credentials.
- GitHub, Google and a magic link to the same confirmed email sign in as one user.
- Signing in with Cloudflare to an email already confirmed through GitHub reaches the same user, and Cloudflare's consent screen asks for no access to the person's accounts.
- A magic link signs in once; a second use, or a use after five minutes, is refused.
- An anonymous reader can open a public PRD but not a private room. A guest can join only granted PRDs, and revoking access stops subsequent protected updates and writes on an existing connection.
- A room that hibernates wakes with no lost accepted revisions, comments or events. If the Effect EventLog candidate is used, the browser/CLI spike must prove this before adoption.
- Concurrent replies are both retained; conflicting edits to the same comment do not silently overwrite one another. A changed passage leaves the comment and its revision anchor intact.
- A client resubmitting events after a disconnect is checked against current permissions, and authorized clients derive the same committed task statuses.
- After a room has shown a diff and a session, its Durable Object, its R2 bucket and its D1 database hold no line of either.
- A query on a workspace-owned D1 table with no workspace filter is refused before it reaches D1, and a query naming a column its table does not have fails `pnpm check`.

## Known gaps {#prd.known-gaps}

Defects found in review and left for later. Each says what goes wrong, why it was left and what fixed looks like.

### Indexing before the first plan question {#prd.known-gaps.index-before-review}

On a fresh plan, `prd plan` finishes indexing the new spec before it asks `Draft tasks from this spec?`, so a slow index keeps the person waiting although `spec.md` is already written. The planning steps allow the index to run while the person reviews. Running the two together was tried and withdrawn: an edit to `spec.md` saved after the answer counted as approved, the index printed over the question, and a declined spec was indexed again. Fixed, the question appears while the index runs, the plan is drafted from the spec as it was when the person answered, and the index's output waits for the answer.

Done when:

- Draft: On a fresh plan, `Draft tasks from this spec?` appears while the new spec is still being indexed. {#prd.known-gaps.index-before-review#v1}
- Draft: After answering yes, an edit to `spec.md` saved before the tasks are drafted is refused, and the tasks are drafted from the spec as it was when the person answered. {#prd.known-gaps.index-before-review#v2}
- Draft: Nothing the index prints appears while the question waits for an answer. {#prd.known-gaps.index-before-review#v3}
- Draft: After a yes, the tasks start being drafted while the index finishes. {#prd.known-gaps.index-before-review#v4}
- Draft: Answering no while the index runs makes no further model call. {#prd.known-gaps.index-before-review#v5}

### Recovering an interrupted approval {#prd.known-gaps.interrupted-approval}

When an approval that has already published a file stops, the next attempt takes over its claim and then copies the record of the files that claim published. These are two separate steps. A process that exits between them leaves the decision pointing at a claim with no record, and the next retry fails with `stale-decision`, although an earlier attempt of the same approval wrote the file. It needs a process to exit in that narrow window, and closing it changes how the operation journal hands a claim on, so it was left for a change of its own. Fixed, the claim and its record move in one transaction, or the decision keeps a lasting link to the attempt before it.

Done when:

- Draft: An approval whose process exits at any point, including between taking over the earlier claim and copying its record, finishes when it is continued again, and writes the manifest that was reviewed. {#prd.known-gaps.interrupted-approval#v1}
- Draft: Continuing it after such an exit never fails with `stale-decision` because of a file an earlier attempt of the same approval wrote. {#prd.known-gaps.interrupted-approval#v2}

### Edits made while a planning step rewrites a file {#prd.known-gaps.edits-during-a-step}

A step that replaces one of its own inputs, such as `prd.md` while statements are drafted, saves the whole file as derived from what it read. An edit saved meanwhile is overwritten, and the decision is still issued, because the check for changed files takes the step's own write as its new starting point. It needs an edit saved during the seconds a step runs, and the fix adds a check before every replacement a step makes, so it was left for a change of its own. Fixed, the step compares the file with the revision it read before each replacement, and refuses the run as stale when it changed.

Done when:

- Draft: Editing `prd.md` while `prd plan` drafts statements stops the run as stale, and `prd.md` still holds the edit. {#prd.known-gaps.edits-during-a-step#v1}
- Draft: No planning step overwrites an edit saved to a file it is about to replace. {#prd.known-gaps.edits-during-a-step#v2}

### Link previews without a bound {#prd.known-gaps.link-previews}

Resolving a PRD's links asks about every distinct target, with an access check, a directory read and two room calls for each, and no limit. A PRD with hundreds of links to other PRDs can need more than one Worker request may do, and its public page fails with it. The fix changes the links route, the reader and the public page together, so it was left for a change of its own. The decided fix is to page the targets: the links route answers a bounded page with a cursor for the next, the reader asks for more as links come into view, and the server-rendered public page resolves the first page only. A target not yet resolved shows the author's link text. A stored excerpt in D1 was considered and rejected: the D1 copy can lag the room, and text from an older revision, possibly from when the PRD was private, could reach a public reader.

Done when:

- Draft: Asking for a PRD's links returns at most one page of targets and a cursor for the next. {#prd.known-gaps.link-previews#v1}
- Draft: Scrolling a PRD with hundreds of links to other PRDs resolves the links as they come into view. {#prd.known-gaps.link-previews#v2}
- Draft: A signed-out reader opens a public PRD with hundreds of links to other PRDs, and its page shows the previews of the first page of links. {#prd.known-gaps.link-previews#v3}
- Draft: A link not yet resolved shows the author's link text, never "No access". {#prd.known-gaps.link-previews#v4}

### Smaller findings {#prd.known-gaps.smaller-findings}

What the same review, of the stats, MCP and hosted stack in pull requests #413 to #427, found and left that has no section of its own above. Each entry names the pull request it was found on and the file to start from, and says why it was left. None has done-when statements yet. An entry leaves this list when it is fixed, when it gets a section of its own, or when its decision is written into the section it changes.

Defects:

- Planning's stale check and the writes after it are not one step (#420, `packages/cli/src/operations/plan.ts`). An edit that lands between the check and the renames is overwritten. The file system has no compare-and-swap rename, so a second check only narrows the window.
- A part review that stopped and is continued with `--continue` counts draft warnings over the whole PRD, not the part (#433).
- The start of a plan hashes the five decision files twice (#433).
- Two processes that reclaim the same dead credentials lock at the same moment can remove a new writer's lock (#409, `packages/cli/src/credentials.ts`). Closing it needs an advisory lock from the operating system.
- A `serve_start` cancelled after the viewer is listening and before its state is stored leaves a viewer the MCP server does not know about (#425, `packages/cli/src/operations/serve.ts`). It was found by reading and could not be reproduced.
- Every public save, privacy switch and rename filters the public search table by `document_id`, which the full-text table does not index, so each one scans the whole table and slows as public PRDs are added (#402, `apps/hosted/src/d1/search.ts`). The visibility spec sets that schema.
- On a public page, a reference-style link's label can drift from the offsets of the visible text, the index parser in core lacks the viewer's Markdown extensions, and a section link built as `/section/<id>` may not navigate without JavaScript (#403, `apps/viewer/src/public-article.ts`). No case reproduced it.
- A backup's digest is a plain SHA-256, so it finds damage and not tampering: anyone who can edit a stored backup can recompute it (#412, `packages/contract/src/hosted/archive.ts`). The source and the destination share no secret to key it with. The backup guide says so.
- The admin routes have no rate limit (#412). `OPERATOR_TOKEN` unlocks an export of every private PRD and every email address; it has to be at least 32 characters.
- The deployment settings accept two paid plans with the same name or the same price ID, and the lookup takes the first without a word (#411, `decodePlans` in `apps/hosted/src/plans.ts`).
- The viewer embedded in a docs page is an iframe with no `sandbox` and no `referrerpolicy`, so with `VITE_DEMO_ORIGIN` on another origin it can run scripts and navigate the top page (#387, `apps/docs/src/viewerEmbed.ts`). A sandbox was not added because it could not be checked in a browser.
- The embed's "Open this example in the full viewer" label and its iframe title are not in the docs search index (#393, `apps/docs/src/viewerEmbed.ts`).
- The hosted docs build reads `CAIRN_SUPPORT` only from the shell and `apps/hosted/.env`, so a deploy that gives Alchemy its settings another way publishes a support page that disagrees with the Worker's contact (#427, `apps/docs/scripts/build.ts`).

Tests that are missing:

- The credentials file's path under `%APPDATA%` on Windows (#409).
- The lookup of earlier Alchemy state that keeps the existing D1 database, R2 bucket and Worker from being renamed, and so replaced, when `CAIRN_STAGE` is first set (#411, `apps/hosted/alchemy.run.ts`). Only the pure name function is tested.
- The device consent page's behaviour (#409). Its test checks the text of the served script, because lint refuses the `new Function` a test that runs it would need.

Decisions for the owner:

- `terminalFailureRate` leaves out a task that ran out of attempts on `infra` or `upstream` failures: it counts among the tasks and never as terminal (#416, `packages/core/src/metrics.ts`). Cost per verified task defines the rate as the share of tasks that reached their limit without verifying, whatever made the attempts fail. The code applies the metrics spec's rule that model failure rates count only `checks` and `agent` failures to this rate as well. The PRD and the code disagree, and one of them changes.
- `prd stats` is given the OTLP runtime (#418, `packages/cli/src/commands/index.ts`). Two spec sections disagree on whether anything may leave the machine.
- `prd judge --strict` exits 0 with judging skipped when `TYPESAFE_API_KEY` is unset and the config names no `judge.gatewayTokenEnv`, so a strict gate in a script passes without judging anything (#424, `packages/cli/src/operations/judge.ts`). With a gateway token variable named and unset, it fails and names the variable. The spec allows skipping.

Billing, set aside until there are paid tiers (#410):

- A subscription on a price that is no longer among the plans is mapped to the free plan, or ignored when the workspace has no row, so a paying workspace drops to free, and a checkout that completes while a price is rotated is charged with no entitlement (`apps/hosted/src/billing/webhooks.ts`).
- Grace is keyed by invoice, so a new invoice on a subscription that stays past due starts a fresh grace window, and a test asserts the renewed access.
- After a checkout session expires, or its subscription is cancelled, the next checkout request deletes the stale attempt and fails with "Retry checkout" (`apps/hosted/src/http/billing.ts`).
- A Stripe or D1 failure in the webhook is a defect, so a permanent failure answers 500 on every one of Stripe's retries instead of being recorded or acknowledged.

## Later {#prd.later}

- Explore asking questions in a PRD room. During a real team check-in, collect questions the progress summary leaves unanswered. Try “What did Maya review this week that is still waiting to land?” against dated reviews and task status. Try “Why did we put sharing saved filters on hold?” against requirements and discussion, including cases where the team used different words for the same feature. Each answer should link to evidence the reader can open and say when the room has no recorded answer. Start with records the reader can access in that room. Compare ordinary text search with vector search on the team's actual questions before deciding whether to store embeddings. This experiment can run during the teammate milestone without gating it.
- Rich editing beyond basic markdown: embeds, simultaneous collaborative text editing and inline visual diffs. Comments, replies and resolution already belong to launch.
- Section-level and mixed-audience sharing, review invitations pinned to selected revisions, and live editing across different section permissions. Whole-PRD member and guest access ships first.
- Google Docs-style visual history and detailed edit attribution, document forks and automatic offline merging. Basic revision list, earlier-version reading and restore already belong to launch.
- Workspace-wide activity feeds and expanded cross-document reporting beyond the initial PRD directory and links.
- A map of the whole plan on one screen: every PRD section, spec section and stack at once, with every curve drawn. The prototype has it as its Map variant.
- An inbox view of agent activity across rooms.
- The plan on the phone: the panes side by side, the curves, the diagrams and the code view, drawn natively. The mobile spike says how far the viewer gets on `MasonHost`.
- More in the terminal view: approving a gate, reading the plan and its two reviews, and following an agent's output while it runs. The last needs the orchestrator to publish output as it is written, which the orchestrator contract does not ask for. Starting, detaching from and cancelling a run stay with the orchestrator unless prddd becomes one.
- Drift detection that flags or proposes spec updates when code diverges.
- Cost per PRD section, and the outcome metrics drawn in the viewer as well as printed by `prd stats`: cost by model and category, trends over time and retry chains.
- Choosing a recovery during a run: after a failed attempt, pick a retry, a stronger model, another harness, more context or a smaller task from the failure reason and the attempts so far. Each recovery tried continues from the failed attempt's conversation on its own branch, so a retry with a different model or more context starts from what the failed attempt already knew, and the recoveries do not see each other.
- Comparing models across tasks of different difficulty, and a regression rate: verified tasks whose work was later reverted or reopened.
- Routing across parallel stacks for the plan as a whole, such as spending more on the critical path.
- Judging during a run: before a task starts, and on its diff after it is done.
- Adapters for Vercel Board and other agent message boards.
- Notes across rooms, such as every open note for one person, indexed in D1.
- Code from a signed-in person's own machine: a background process started by `prd connect` sends the hosted viewer the diffs of private or unpushed commits, with no GitHub App. Public code is already read from GitHub (see `prd.code-view.github`).
- Code and sessions read from GitLab and other git hosts, and sessions encrypted on the machine that made them, for a team that wants a hosted room unable to read them even in passing.
- A SOC 2 report for the hosted service.
- [Effect Cluster](https://alchemy.run/cluster/what-is-effect-cluster/) as a later implementation option for durable background work and scheduled cleanup. Workspace and guest invitations already work at launch without depending on this adoption. On Cloudflare its [Durable Object pool](https://alchemy.run/cluster/cloudflare) makes each entity a Durable Object reached over RPC, with its state in memory, so the room itself stays a plain Durable Object with hibernatable WebSockets.
- An agent session planning as a participant in a shared room through MCP, building on local agent access.
- Scoring planners against a reference plan, so a provider is chosen on measured quality and cost.
- State diagrams drawn from the machines themselves.
- A workspace's data in the customer's own Cloudflare account. A workspace owner connects a Cloudflare account through Cloudflare's OAuth consent, choosing the account and seeing what prddd may do, as they would install the GitHub App. prddd then deploys the parts that hold the workspace's content, its rooms, database and stored bodies, into that account, while the hosted site keeps sign-in, the directory and the screens. The owner can revoke the grant in Cloudflare at any time, and the deployment and its data stay in their account. This sits between the managed service and self-hosting. It starts with a spike: from prddd's Worker, with a token from a private OAuth client, create a Durable Object namespace, a D1 database, an R2 bucket and a Worker secret in another account, and list the scopes that took. The spike also answers how long prddd keeps the token, how an upgrade reaches every connected account and what a revoked account is left running, and whether the browser talks to the customer's Worker directly, since content that passes through prddd's site can be read in passing.
- A plan split across several PRD files, with one set of section IDs and one manifest.
- Questions before the spec. After the done-when statements are settled and before the spec is written, `prd plan` lists what the part being planned leaves open: places where two careful readers would build different things, such as a state the PRD relies on without saying how prddd learns that it changed. The judge keeps a question only when it is confident the answers would change what gets built. Each question is shown under its section with the planner's proposed answer, and the person answers in their own words, accepts the proposal or skips it. An answer goes into `prd.md` as the person's text. A skipped question leaves the planner's assumption written in the spec section, and `prd plan` ends with a warning that counts them. Judging already reports whether an agent could build a spec section without asking a question, but only after the spec is written; this asks the person first. It changes the rule that drafts are the only text `prd plan` adds to the PRD.
- Several independent plans in one local repo, for a monorepo that holds more than one product. Multiple independent PRDs in a hosted workspace already belong to launch.

## Refactors {#prd.refactors}

Patterns that make the code smaller without changing what it does. Each says where it came from and where it is used, so the next change reaches for it instead of writing the repetition again.

### Service factories {#prd.refactors.service-factories}

When several services share one shape and differ only in a type and an ID, a curried factory wraps `Context.Service` and attaches what every member of the family shares, such as its layer. Each member is then declared in one line, yielded as an ordinary service, and carries its own layer, so the repetition lives in one function instead of every file. The factory's return type is named by an interface, so the signature a reader sees is the one the factory declares. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=7) at Effect Miami 3, from 0:07, in its chapter "Service factories". He credits Effect Atom for it.

- Test doubles that several tests build alike, such as a scripted terminal, a stub planner or an HTTP client that records its requests, are written once as shared fixtures.
- The Effect checklist carries the pattern, so a reviewer asks for it in a diff that repeats a service.

### Configuring with a layer {#prd.refactors.layer-config}

prddd chooses its models from strings. `.cairn/config.json` names a `planner.source`, a `planner.provider` and a model, and `models.ts` matches those strings to one of six implementations, then builds the client from `planner.keyEnv`, `planner.baseUrl` and `planner.gatewayTokenEnv`. The judge reads `judge.model`, `judge.baseUrl` and `judge.gatewayTokenEnv` the same way. Each new provider, and each new way to reach one, adds a branch to that match and fields to the config, and the config can only reach what prddd already wrote; the OpenAI Decisions judge would be the next branch. Instead, a project can hand prddd a layer. `.cairn/config.ts` is ordinary TypeScript whose default export holds the layer of each model, built with the provider package's own `layer` and its key read with `Config.Redacted`. prddd imports the file, decodes the export with a schema that accepts only a layer, and provides it to the planner and the judge, which only ever see `LanguageModel` and `DecisionModel`. The layer is the extension point: any implementation of the service works, with whatever it depends on, and the schema keeps the boundary validated and typed like any other input. The pattern comes from the same talk, [from 3:56](https://youtu.be/_tSGby_q890?t=236).

- `config.ts` may export `planner`, the planner's `LanguageModel`; `plannerSmall`, the model of the small calls, which defaults to `planner`; and `judge`, the judge's `DecisionModel`. A model it leaves out is built from `config.json` as it is now.
- `config.json` keeps every field it has, so a project that writes no TypeScript changes nothing. Its strings become the default layers instead of the only way in.
- A `config.ts` that does not import, or whose export does not decode, stops `prd plan` and `prd judge` before they change a file, with a message that names the field. `prd doctor` reports it on its config line.
- `--source`, `--provider` and `--model` replace `config.json` fields for one run. For a model that `config.ts` provides they are refused, and the message names the file.
- prddd reads no key itself. The key stays in the person's environment, and the layer reads it when it is built.
- The Effect checklist in `.agent_sources` carries the pattern, so a reviewer asks for a layer where a diff adds a string that picks an implementation.

### Optional services {#prd.refactors.optional-services}

Some services are optional. `prd plan` judges its drafts when a decision model is configured, and plans without judging when none is. prddd decides that twice: the command reads `TYPESAFE_API_KEY` and `judge.gatewayTokenEnv` to choose between the live judge and a stand-in whose every call fails, and each judging checkpoint reads the same two settings again to decide whether to call it. Instead, code that can do without a service asks for it with `Effect.serviceOption`, which answers whether the service was provided rather than requiring it, and the layers that are provided are the configuration: no flag, no registry, no list of enabled services to keep in step with what is built. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=498) at Effect Miami 3, from 8:18, in its chapter "Capabilities and metadata"; `Effect.serviceOption` comes in [at 10:22](https://youtu.be/_tSGby_q890?t=622).

- `prd plan` provides a `Judge` only when a key or a gateway token is configured, and its checkpoints ask for one. Without one, the plan says once that judging was skipped, as it does now.
- A service the code cannot do without stays a requirement the type checker enforces: the planner of a run that calls it, and the judge of `prd judge`.
- The adapters still to come take the same shape. A commit's session is read by the reader for the agent that wrote it, asked for by that agent's name; a commit whose agent has no reader provided shows its diff alone and says why, and no list of supported agents goes in `config.json`.
- The Effect checklist in `.agent_sources` carries the pattern, so a reviewer asks for it where a diff adds a flag that says whether a service is there, or a stand-in service whose calls all fail.

### Branching conversations {#prd.refactors.branching-conversations}

Every planner call is one-shot. A retry fills `retry.md` and sends it around the whole original prompt again, and the splits of a round run concurrently and each sends the spec again. Instead, a chat is a service whose history lives in a `Ref`, and `branch` gives one effect its own copy of it: it reads the history, builds a new chat from it with `Chat.fromPrompt`, and provides that chat with `Effect.provideServiceEffect`, so the code that uses the chat never knows. Concurrent calls never interleave their turns, each sees the shared opening and only its own turns, and the outer chat keeps just the opening. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=703) at Effect Miami 3, from 11:43, in its chapter "Branching conversations".

- Each planner call holds its own conversation. A retry is a follow-up turn that carries only the error, not the prompt again.
- The splits of one round branch from a trunk that opens with the rules of a split, so each split adds only its own turns. A split is sent the spec sections its task builds, never the whole spec: a model called through an agent CLI is sent the whole conversation again on every call, so an opening that held the spec would be paid for by every split.
- State that must add up across branches, such as a budget or a running total, stays one `Ref` and is never branched.
- The Effect checklist in `.agent_sources` carries the pattern, so a reviewer asks for it where a diff re-sends a prompt that a conversation already holds, or shares one history between calls that run at once.
- Where the pattern does not fit, or does not fit yet, is written down here so it is not looked for again:
  - Indexing a section sends only that section. Its calls share no opening, so each has a chat of its own and there is nothing to branch from.
  - The in-memory repository of the git tests and the in-memory `.cairn/` of a dry run keep their state in a `Ref` as a chat does. Each gets a `branch` of its own when a feature forks it: checking a landing order on a copy of the repository (see landing order) and comparing planners in one run (see comparing planners). Until then nothing would call it.
  - Asking about done-when statements is not a fit. A statement the person settles is written into `prd.md`, and the spec step reads it from there, so the spec needs the file, not the conversation that drafted it.

### Carrying context {#prd.refactors.carrying-context}

Some effects are stored at one point and run at another, by code with a different context: a handler kept in a registry, a callback that a library or a runtime calls later, the system under test that `@xstate/test` drives from outside the test's fiber. Such an effect runs with whatever the runner has, so it takes its own context along: `Effect.context` captures it where the effect is stored, and `Effect.provideContext` gives it back where it runs. `Effect.context` is typed by what the effect needs but captures every service of the fiber, the `Scope` of the layer or test that captured it included, and when the context is provided the captured services win over the runner's. So the capture chooses what goes along, with `Context.pick` or `Context.omit`, and each run is scoped before the captured context is provided, so its own `Scope` sits closest to it and releases what it acquired. With the two the other way round, the captured `Scope` shadows the fresh one and whatever a run acquires stays open until the app shuts down. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=949) at Effect Miami 3, from 15:49, in its chapter "Carrying context".

- Tests that hand their services to code outside their fiber leave the test's `Scope` behind, and a test double built in a layer keeps only the services its calls need.
- The work still to come stores effects and runs them later, and takes the pattern:
  - The MCP server's tool registry holds one handler per tool, which the transport calls. Each call runs with the services captured at startup and a `Scope` of its own, so cancelling a call ends the child processes it started (see agent access).
  - The hosted Worker's request and cron handlers, and the room's socket, alarm and RPC entry points, are called by the Cloudflare runtime outside any fiber. Each call runs with the services built from the bindings and a scope of its own, and a room that wakes from hibernation builds them again.
  - `prd watch`'s key, resize and signal listeners (see terminal view), and `prd connect sync --watch`, which syncs again when a file changes.
  - The viewer's subscriptions on Effect UI, which the host starts with the context it hands them (see Effect UI).
  - The adapters still to come, whose runner calls back on an agent's events.
- Where it already fits, written down here so it is not looked for again:
  - A handler that needs a scope for each call can keep `Scope` in its requirements and let its caller provide one, as the presence room's `join` does for each socket.
  - `@xstate/effect` captures the context when it creates an actor and puts a scope of the actor's own in place of the caller's, so the room machine needs nothing more.
  - The viewer's DOM listeners put a Message on a queue and run no effect, so they carry no context.
- The Effect checklist in `.agent_sources` carries the pattern, so a reviewer asks for it where a diff captures `Effect.context()` whole, or provides a captured context outside `Effect.scoped`.

### Errors that render themselves {#prd.refactors.errors-that-render-themselves}

A server that picks each status in its handlers, catching one error for a `404` and another for a `400`, has to remember every error at every route, and an error it forgets becomes a `500`. Each failure a caller can cause says instead what it becomes: its class renders its own response through `HttpServerRespondable`, or, under `HttpApi`, its schema carries its status, and a handler only fails. Such a failure is also marked with `ErrorReporter.ignore`, so the server's error reporter hears only about what nobody expected. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=1208) at Effect Miami 3, from 20:08, in its chapter "Errors that render themselves".

- `prd serve`'s API routes only fail. A parameter that does not decode, a SHA git does not have and a session the store does not hold each render their `400` or `404`, with the same body as before, and are not reported. Any other failure is a `500` that the server logs as an error with its cause.
- The work still to come takes the pattern:
  - The hosted API's errors are classes in the hosted contract, each with its status. A denied read and an ID that does not exist fail with the same `NotFound`, so their responses cannot drift apart. The routes are declared with `HttpApi`, so `prd connect` and the hosted viewer call them through a client typed from the same definition and get each refusal back as its class.
  - The Worker reaches a document's room through Effect RPC, whose error schemas are the same classes, so a room's `stale-revision` reaches the Worker's route as the error itself and renders as it would anywhere.
  - The shape also works where a failure becomes something other than a response. Each error a CLI operation can fail with declares its own code and hint, and the CLI and MCP adapters read them from the error, instead of one function mapping every error and turning a forgotten one into `internal` (see agent access).
- Where it does not fit, written down here so it is not looked for again:
  - The viewer's files route answers a path it cannot serve with the viewer's page or a `404`, and has no domain error to render.
  - The presence socket answers with frames, not statuses.
  - The patch routes stay `text/plain`, because the code view shows a failed fetch's body as git wrote it. RFC 9457 problem details, which `effect/http` ships as `ProblemDetails`, would only wrap that text.
- The Effect checklist in `.agent_sources` carries the pattern, with a note on the API and the traps found while building it, so a reviewer asks for it where a diff chooses a status beside a handler.

### Atomic writes {#prd.refactors.atomic-writes}

A file written in place is seen half written by anyone who reads it while the write runs, and is left half written when the write stops: a Ctrl-C, a crash, a full disk. A file prddd writes appears all at once or not at all instead. The write goes somewhere private first and is then published with one atomic file-system call: a rename to replace a file, a link to create one only if it is absent. The private place is a directory beside the file, removed whether the write succeeds, fails or is interrupted. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=1366) at Effect Miami 3, from 22:46, in its chapter "Atomic writes".

- The CLI replaces every file it writes through one function. A second function creates a file only if it is absent, ready for the work still to come; nothing calls it yet.
  - `prd ids`'s `prd.md` and `spec.md`, `prd plan`'s `manifest.json`, `spec.md` and each task record, section entry and judgment it writes, the `prd.md` it saves after each answer about a statement, the stack diagram in `.cairn/stacks.md` and each judgment `prd judge` writes. `prd status` writes no file (see plan files that merge). A Ctrl-C while one of them is written leaves the old file or the new one, never a truncated PRD.
  - `prd init` builds `.cairn/` in a private directory and renames it into place, so a failed or interrupted init leaves no partial `.cairn/` that the next init refuses. Of two inits racing, one makes `.cairn/` and the other says it is already there, and only the one that made it adds its line to `.gitignore`.
  - A dry run of `prd plan` still writes nothing.
  - Each file `prd plan` writes is whole, but they are not published together. Until the last rename a reader can see a new task record beside a spec section whose entry is not written yet, and `prd lint` reports what is missing. Staging every file before the first rename would narrow that window, not close it.
- The scripts' record of checked commits, the demo trace, the generated agent-source indexes and the record of cached Ratstack sources are written the same way. The check lock already took its lock by link.
- The work still to come takes the pattern:
  - The agent operations write every file through one function that records what it wrote (see agent access). It is built on the same replace, with a private directory rather than a bare temporary file, so an interrupted operation leaves nothing behind by construction.
  - `prd watch` and `prd serve` watch the `.cairn/` directory, not each file, because a rename replaces the file a watcher held.
  - `prd connect sync` writes a document that changed remotely with the same replace, and `connect.json` too. The conflict copy, `prd.hosted.md` or `spec.hosted.md`, is the latest hosted text, so it is replaced the same way rather than created only if absent.
  - The demo's patches and the docs' reference pages, written at build time.
  - A form of the replace that takes bytes, for the cached Ratstack documents, which are still written in place because their record holds the hash of their bytes.
- Where it does not fit, written down here so it is not looked for again:
  - `events.jsonl` is appended to by several writers. Replacing it would drop a line appended between the copy and the rename.
  - `cairn.db` holds the sessions, the notes and the operation log, and has SQLite's transactions.
  - The hosted stores, the room's SQLite, D1 and R2, publish through their own transactions and puts.
  - The planner's temporary directory, where `codex` reads the schema of its reply, is private already: only the process the planner starts reads it, and only after the write ends.
- The Effect checklist in `.agent_sources` carries the pattern, with a note on the API, so a reviewer asks for it where a diff writes a file in place that something else reads.

### Variant schemas {#prd.refactors.variant-schemas}

One record often goes to several places, and each place sees a different part of it. A task is proposed by the planner's model without the ID, branch and gate prddd gives it later, and is stored with them. A `spec.json` entry is partly derived by code from `spec.md` and the manifest and partly written by the model from the section's prose. A session is handed to the store without the time it was stored, is a row with its redaction counts as JSON text, and comes back with both. Written as separate schemas, those shapes are kept in step by hand: a second struct that repeats most of the first, a pick of field names in one file and an omit of the same names in another. A field added to one and forgotten in another goes wrong without a word: an ID the model is asked to write, a column a reader never gets back. Instead a record's fields are declared once, each saying which of the record's places have it, and the schema for each place is extracted from that one declaration. Effect's `VariantSchema` does this, and `Model` is the same idea made for a database table. The extracted schemas are ordinary structs. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=1561) at Effect Miami 3, from 26:01, in its chapter "Variant schemas".

- A `spec.json` entry declares which fields code derives and which the planner extracts from prose. The entry, the derived fields that lint compares and the prose the model is asked for are each taken from that declaration, and no list of field names is kept beside it.
- A task declares which fields the model proposes and which prddd fills: the ID, branch, parent, worktree, gate and order. Its status, commits and sessions are in neither shape: they are worked out when the plan is read and are not stored (see plan files that merge). A draft cannot carry a field prddd fills, and it names the tasks it depends on by title where the manifest names them by ID. What the model is told about each field is unchanged.
- The sessions table in `cairn.db` is declared once. The redaction counts are JSON text in the row and an object in memory, and the store sets the time a session was stored, so a session handed to it has none.
- Nothing changes in the files and rows prddd writes or in what the model is sent.
- The work still to come takes the pattern:
  - The trace goes to three audiences: all of it to the viewer on the person's own machine, no private usage fields to `prd status --json`, the demo and a shared export, and less again to an anonymous reader of a public PRD. Each field says which audiences have it, and each audience gets the trace encoded with its own schema, so no code deletes fields one by one and a field added later states its audience where it is declared (see session cost estimates and public and private PRDs).
  - The hosted contract declares a revision, a document and a comment once each: what a client sends, what the room keeps and what a reader gets. The author, the time and the ID are set by the server and are in no shape a request decodes, so a client cannot claim them.
  - An agent's credential is stored as the hash of its secret, which is in no shape the hosted API returns.
  - The other tables in `cairn.db` are declared as the sessions table is: the notes, whose ID and time the store gives, the usage reports and calls, the operation log and the plan's decisions.
- Where it does not fit, written down here so it is not looked for again:
  - A function that reads a few fields of a record narrows its input to them, as the stacks and the reader of `git log` do. That is not a place the record goes.
  - A shape that only adds fields to another stays an extension: the trace's task, judgment and commit add what is derived to what is stored. For the same reason the trace's task is not a third shape of a task.
  - An event in `events.jsonl` has one shape, whose defaults are filled when it is read.
- `VariantSchema` and `Model` are marked unstable. Effect's version is pinned, so an upgrade is a deliberate change, and tests that name the fields of each shape catch a change in how they behave.
- The Effect checklist in `.agent_sources` carries the pattern, with a note on the API and the traps, so a reviewer asks for it where a diff writes a second schema for a record that already has one.

### Schemas from the model {#prd.refactors.schemas-from-the-model}

Some of what the planner asks a model for has a shape known only when it runs: the categories a repo lists in its config, the IDs of the part being planned, the sections and items a reply must answer for. The planner's schemas take a free string there, the prompt lists what is allowed, and a check refuses a reply that strays, which costs another call. A schema is a value, so it can be built once the run knows what is allowed, and the model is then held to the list by the schema it is sent instead of being told about it. Taken further, the shape can come from the model itself: given a small, closed vocabulary for describing fields, a model describes a shape, prddd turns the description into a real schema, and a second call asks for a value of it. The pattern comes from Harry Solovay's talk [Advanced Effect Design Patterns](https://youtu.be/_tSGby_q890?t=2459) at Effect Miami 3, from 40:59, in its chapter "Schemas from the model".

- The planner builds each reply schema from what the run knows. A task draft's category is one of the config's categories and its model one of the configured models, and its PRD and spec sections are among those of the part and of the spec sections it is drafted for. Statement drafts are keyed by the sections and items asked about, so a reply answers each of them once and no other.
- The checks that refuse a stray reply stay, for what a schema sent to a provider cannot say. A list too long for a provider's limit on enumerated values stays a string, and the check refuses a stray reply as it does now. An index item's ID must start with its section's ID, and a pattern reaches a provider only as a description, so the check alone holds that rule.
- Two pieces are already in place. The judge's model question classifies over the models the config names, and the planners run through the Claude and Codex CLIs turn whatever schema they are given into JSON Schema with the provider's rules, so a schema built at run time reaches them unchanged.
- What the model is told about each field is unchanged, and nothing changes in the files prddd writes.
- The work still to come takes the pattern:
  - A planning decision returned to an agent carries the schema of its answer, built from what it asks: the answers to a statements decision name exactly its drafts. An MCP client can show that schema as a form, and `plan-continue` and `--answers` decode through it, so an answer about a statement the decision did not ask about is refused (see agent access).
  - A tool of `prd mcp` whose result needs a person's answer carries the schema of that answer, and the call that continues decodes through it (see agent access).
  - Routing pairs each eligible model with the reasoning settings it supports, so a recommendation or a `set` override cannot name a setting the model lacks (see choosing models for tasks).
  - A review of a task, by a person at its gate or by the second model, answers each of the task's statements, whether it is met and on what evidence, and no other. A second-model review that writes notes anchors that answer to the task instead of free text, and a note's own schema stays fixed. Approving a gate stays one act (see from statement to task, and notes in the viewer).
  - The judge's first checkpoint asks one probability question per statement a spec section implements, built from the spec: that the section's tests prove it. These sit beside the fixed questions it asks of every section (see judging the plan).
- Ideas not yet decided, kept here to come back to:
  - The questions an agent would ask. The first checkpoint reports whether an agent could build a section without asking a question. The planner could instead propose those questions as a shape whose fields are the questions, each yes or no, one of given options, or text. prddd turns it into a schema and puts it to the person, in the terminal, the viewer or an MCP form, or to the planner with the PRD. The answers go into the spec section as text, so the spec step reads them from the file as it reads statements. Today the checkpoint reports and does not ask.
  - Fields a PRD wants tracked. Once per PRD, the planner proposes fields worth tracking on each of its tasks: a payments PRD might want whether a task needs a PCI review, a migration PRD the task's rollback plan. A person confirms them in the config, and the task draft's schema is extended with them. The manifest would need a place for them.
- Where it does not fit, written down here so it is not looked for again:
  - A reply whose fields are fixed when the code is written, such as a task draft's own fields or the prose of the spec index, keeps its schema in the contract. A first call that only restates a known shape is a round trip for nothing.
  - The reader of each agent's session logs is written for a format known in advance. A shape a model proposes for a log it has not seen would be a guess at the redaction boundary.
  - Conflict scores, gate detection and lint are code over config and git, with no model.
  - Failure reasons, verdicts and judgments are fixed vocabularies in the contract.
  - Comparing planners or decision providers is a different pattern: one effect run with a layer for each model.
- The Effect checklist in `.agent_sources` carries the pattern, with a note on the API and the traps, so a reviewer asks for it where a diff checks a model's reply against a list the schema could hold.
