# Spec {#spec.spec}

#### Statement steps {#spec.contract.links.statement-step}

- Implements: `prd.deep-links.targets.statements`
- Files: `packages/contract/src/link.ts`, `packages/contract/test/link.test.ts`, `packages/contract/schema/`
- Depends on: `spec.contract.links`, `spec.contract.items-and-statements`

A done-when statement gets a link step of its own. `link.ts` adds one member to `Step`:

```ts
Step += { kind: "statement"; id: StatementId } // a done-when statement in the PRD, by its ID
```

- A statement step is written as `/statement/<id>`. Its argument is encoded with `encodeURIComponent` like every other argument, so `prd.launch.workspaces#v3` is written `/statement/prd.launch.workspaces%23v3`. The `#` never reaches the address bar as a fragment.
- `StatementId` is imported from `ids.ts`. It decodes through its own schema, so `spec.x#v1` and `prd.x#v0` are refused.
- Well-formedness: a statement step may stand wherever a `section` step may. It is never written after a `diff`, `commit` or `turn`, by the rule that already limits what follows those steps. I chose a new step kind over widening `section`'s ID, because a statement is not a heading or an item, and the viewer opens it differently.
- `statement` is not `api`, `presence` or `assets`, so the new path segment does not collide with a server route or a built file.

The JSON Schema files are generated again.

Tests, in `link.test.ts`:

- The round-trip property's arbitraries gain the statement step. Encoding and then decoding any well-formed link that holds one gives the same steps.
- `/statement/prd.launch.workspaces%23v3` decodes to one statement step with that ID, and encodes back to the same path.
- `/statement/spec.viewer%23v1`, `/statement/prd.x%23v0` and a statement after a `commit` are each refused, and each error names the step and the field.

### Items and statements {#spec.contract.items-and-statements}

#### Statement links {#spec.viewer.deep-links.statement-links}

- Implements: `prd.deep-links.targets.statements`
- Files: `apps/viewer/src/markdown.ts`, `apps/viewer/src/links.ts`, `apps/viewer/src/reader.ts`, `apps/viewer/src/model.ts`, `apps/viewer/src/message.ts`, `apps/viewer/src/update.ts`, `apps/viewer/src/view/prdPaneView.ts`, `apps/viewer/src/view/specPaneView.ts`, `apps/viewer/src/view/detailView.ts`, `apps/viewer/src/view/linkNoticeView.ts`, `apps/viewer/src/ui/components.css`, `apps/viewer/test/links.test.ts`, `apps/viewer/test/markdown.test.ts`, `apps/viewer/test/statement-links.scene.test.ts`
- Depends on: `spec.contract.links.statement-step`, `spec.contract.items-and-statements`, `spec.viewer.deep-links.resolving-a-link`, `spec.viewer.deep-links.opening-a-link`, `spec.viewer.list-items`, `spec.viewer.spec-cards`, `spec.planning.done-when.statements-in-briefs-and-reviews`

A done-when statement in the PRD has a link, reads without its ID, and every place the viewer names a statement, section or list item by ID leads back to it in the PRD.

Rendering statements. `renderMarkdown` reads the items of a `Done when:` list with the same rule `statementsOf` uses (see `spec.planning.done-when.statements`). The statements come from `trace.prd.statements`, matched by line, so the viewer parses nothing a second way.

- A statement's `li` gets `data-statement` holding its ID and `data-wire="statement:<id>"`.
- The trailing ` {#<owner>#v<n>}` is stripped from its text, as an item's `{#id}` already is. `Draft:` and the human tag stay as they are: the reader should still see which statements nobody agreed to.
- The ID is a small button that shows on hover and on focus within the statement. It copies the statement's link through `ClickedCopyLink` with `/statement/<id>`.

Resolving. `resolveLink` gains a row: a `statement` step resolves when `trace.prd.statements` has the ID, and otherwise misses with `statement-missing` and the message "No done-when statement has this ID, so it was deleted or renumbered." A miss stops resolution, as a section miss does.

Opening. `openLink` applies a statement step this way:

- It pins the statement's owner, a PRD section or a list item. A list item can be pinned already (see `spec.viewer.list-items`).
- It sets `reader.maybeLinkedStatement` to the ID.
- The statement's section shows open while the statement is linked, even when the PRD is condensed, as a section holding an active search result does.
- The statement's `li` gets `data-marked`, and its step's scroll command brings `[data-statement="<id>"]` into view in the PRD pane.

`linkOf` writes the linked statement in place of its pinned owner, as it writes a passage in place of its section. Unpinning, or pinning another section, clears `maybeLinkedStatement`. Opening a statement and going Back therefore walk one step each.

Clicking an ID anywhere. `prdReferencesOf(trace)` in `reader.ts` is pure. It gives the set of PRD section, list item and statement IDs the trace holds. `renderMarkdown` gains a `prdReference` hook, which the spec pane, the full spec sections in cards and the detail panel's spec sections pass:

- An inline code span whose whole text is an ID in the set renders as a native button with that text.
- In plain text, a token matching `prd\.[a-z0-9]+(?:[.-][a-z0-9]+)*(?:#v[1-9][0-9]*)?` that is in the set renders the same way. This covers the `(proves prd.x#v1)` endings of a spec section's tests.
- An ID not in the set stays text, so a stray or removed ID is never a dead button.

The task detail's "Done when" block (see `spec.planning.done-when.statements-in-briefs-and-reviews`) shows each statement's ID as the same button.

Each button sends `ClickedPrdReference({ id })`. The update scrolls the PRD pane to `[data-statement]`, `[data-item]` or `[data-section]` with that ID and sets `reader.maybeMarked` to it, the same mark a spec card's `Implements` chip gives (see `spec.viewer.list-items`). It changes neither the pin nor the detail panel. The section that holds the target shows open while it is marked, so a condensed PRD still shows it. The mark clears on the next click or hover elsewhere.

Tests:

- In `markdown.test.ts`, a PRD with a `Done when:` list renders each statement with `data-statement` and no `{#` in its text, and keeps `Draft:`. A prose "Done when …" paragraph gets no `data-statement`.
- In `links.test.ts`, a statement step on a trace that has it resolves, and one for a removed statement gives `statement-missing`. A property: `linkOf(openLink(model, link))` equals the link for generated canonical links that end in a statement step from the demo trace.
- Opening the link `/statement/prd.launch.workspaces%23v3` on the demo trace pins `prd.launch.workspaces`, gives `[data-statement="prd.launch.workspaces#v3"]` `data-marked`, returns a command that scrolls the PRD pane to that element, and the statement's text in the pane holds no `{#`. (proves prd.deep-links.targets.statements#v1)
- Clicking `prd.launch.workspaces#v3` in a task's done-when list in the detail panel, and clicking the same ID in a spec card's full section text, each send `ClickedPrdReference`, scroll the PRD pane to that statement and mark it, and leave the pin and the panel as they were. Clicking a section ID and a list item ID in a spec section's text scrolls to and marks the heading and the item. (proves prd.deep-links.targets.statements#v2)
- An ID in a spec section's text that the trace does not hold renders as text, not a button.

### List items {#spec.viewer.list-items}
