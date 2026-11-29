# State machine audit: Cairn

Run on 2026-11-29 against `main` at `2c36db2`. Whole repository, three machines modelled.

- **Inventory:** about 45 lifecycles across `packages/core`, `packages/contract`,
  `packages/cli`, `apps/viewer`, `apps/hosted` and `scripts`. Two are XState machines; the
  rest are implicit.
- **Modelled in TLA+:** the task status fold with `cairn approve`, the hosted entitlement
  reservation, and `pnpm land --push`.
- **TLC:** 11 runs. The 3 baseline runs (no faults) pass every invariant. The 8 fault runs
  each produce a counterexample.
- **Findings:** 4 from the models, 3 from reading the inventory. None of them corrupts data
  on the happy path; each needs a fault, a clock anomaly or a concurrent writer.

No source file was changed. Everything here is untracked and uncommitted.

## 1. Findings

Classes: **confirmed** means TLC produced the trace and I read each step in the code.
**Unspecified** means the code reaches the state and nothing says what should happen.
**Read, not modelled** means found by reading; no model was run.

### F1. A recorded human approval can be ignored (confirmed, needs out-of-order timestamps)

`cairn approve` passes its guard, appends its line, and the task stays `blocked_on_human`
(or becomes `failed`). Nothing warns: the human's line was used as a `finish`, not an
`approve`.

Trace from `TaskLifecycle.skewed.cfg`, gated task:

1. Agent appends `running`, ts 1. Status `running`. `task-machine.ts:40`
2. Agent appends `blocked_on_human`, ts 2. Status `blocked_on_human`. `derive.ts:106`,
   `task-machine.ts:45-47`
3. `approve` derives the status and passes the guard. `approve.ts:46-61`
4. `approve` appends `done` by `human:` with its own clock, which reads ts 1.
   `approve.ts:84-90`
5. The fold sorts by ts: `running`(1), human `done`(1), `blocked_on_human`(2).
   `derive.ts:78-86`
6. The human `done` arrives while the task is `running`, so it is a `finish` and the gated
   task goes to `blocked_on_human`. `derive.ts:101-103`
7. The agent's line is then an ignored `finish`. Final status: `blocked_on_human`.

`TaskLifecycle.ties.cfg` finds a second route with no skew: an agent `failed` line with the
same millisecond as its `done` line sorts before it (`derive.ts:80`, status rank) and the
approved task derives as `failed`.

With a strictly increasing clock the property holds (`TaskLifecycle.cfg`, 954 states), so
this is reachable only when a line carries a timestamp earlier than, or equal to, a line
already in the log: two machines, a clock step, or an agent that stamps before it writes.

Smallest change: in `approve.ts`, stamp the approval later than the newest event of that
task (`max(now, last + 1 ms)`). A test would call `derive` with the three lines above and
expect `done`.

**Status, 2026-11-29:** fixed on branch `fix/approve-stamps-after-last-event` (commit
`d27c885`): `approve` now stamps one millisecond after the task's latest event when that is
later than now, with a test that failed before the change. Rechecked in the model with the
`ApproveAfterLast` switch:

| Configuration                                                                       | ApprovalHonoured             |
| ----------------------------------------------------------------------------------- | ---------------------------- |
| `TaskLifecycle.approverbehind.cfg` (agents strict, approver's clock behind, no fix) | **violated**                 |
| `TaskLifecycle.approverbehind.fixed.cfg`                                            | holds, 1058 states, complete |
| `TaskLifecycle.strict.fixed.cfg`                                                    | holds, 1058 states, complete |
| `TaskLifecycle.ties.fixed.cfg`, `TaskLifecycle.skewed.fixed.cfg`                    | **still violated**           |

What remains is a different route: an agent line stamped at or before an existing line,
written after `approve` passed its guard (for example a `failed` at ts 1 after `running` 1,
`blocked_on_human` 2). The replay then reaches the approval in `failed`. `approve` prints the
status it derives after appending, so the person sees `failed`, but nothing prevents it.
Closing it needs the fold to stop honouring late lines, or a lock around check and append.

### F2. A reservation leaks when the isolate dies, and can be given back for a write that committed (confirmed in the model; latent)

`withReservation` (`apps/hosted/src/entitlements.ts:191-199`) reserves in one D1 statement
and runs the write in another.

- **Leak**, `Entitlements.crash.cfg`: reserve (count 1), the isolate dies before the write,
  count stays 1 with no document. With a limit of 1 every later request is refused.
  `Effect.uninterruptible` (line 194) does not survive the process, and nothing reconciles:
  the cron's `tick` is `Effect.void` (`worker.ts:29`). A failed release dies the same way
  (line 183).
- **Over the limit**, `Entitlements.ambiguous.cfg`: reserve, D1 commits the write but the
  call reports an error, `onError` releases (line 197), count 0 with one document. The next
  request reserves and writes: two documents on a limit of one. Whether D1 can report an
  error after committing is not something I verified.

Without those two faults all three invariants hold for 3 requests and a limit of 1
(`Entitlements.cfg`, 93 states), so the conditional update itself is sound.

Nothing calls `withReservation`, `reserve` or `adjust` outside the file and its test yet,
so this is a defect waiting for its first caller.

Smallest change: make the count recomputable. Either put the counter update and the
document insert in one `sql.batch`, or have the cron recount `usage` from the rows.

### F3. `pnpm land --push` can stop with pull requests left based on `main` (confirmed, low cost)

Intent at `scripts/land/land.ts:278`: put back every base already moved, then report.

- **Interrupted**, `Land.crash.cfg`: one retarget succeeds, then Ctrl-C or a kill. Restore
  runs only for `CommandFailed` and `PlatformError` (`land.ts:295-299`); an interrupt is
  neither.
- **Restore stops at its first failure**, `Land.restorefails.cfg`: `Effect.forEach` at
  `land.ts:282` aborts on a failing `gh pr edit`, leaves the rest on `main`, and the
  `PushRefused` report is replaced by `CommandFailed`.
- **`gh` fails after GitHub applied the edit**, `Land.ambiguous.cfg`: the base moved, the
  `Ref` was never updated (`land.ts:288-289`), so restore skips it. Not verified against
  `gh`'s behaviour.

`main` itself is safe in every run: `LandedMeansTip` holds in all four configurations. The
damage is pull requests showing the whole stack as their diff until someone resets the base.

Smallest change: run restore from `Effect.onInterrupt`/`ensuring` as well, and restore
with `Effect.forEach(..., { discard: true })` over `Effect.ignore`d edits so one failure
does not stop the rest.

### F4. `done` is not stable: a later commit can turn it back into `blocked_on_human` (unspecified)

`TaskLifecycle.gateflip.cfg`: an ungated task finishes and derives `done`. A later commit
touches a gated path, `effectiveGate` becomes required (`derive.ts:199-217`), the fold is
replayed under the new gate (`derive.ts:343-348`) and the same lines now give
`blocked_on_human`.

The gate appearing is clearly intended. What nothing decides is the history: tasks that
depended on it were `canStart` while it was `done`, and may have started.

Decision for the owner: should a gate found after `done` reopen the task, or raise a
warning and leave the status?

### F5. The code view shows "Loading the diff." forever after a trace refresh (read, not modelled)

On the whole-task view with no pinned head, the patch path comes from the trace's newest
commit. When a poll brings a new commit, `SettledLoadTrace` issues no fetch
(`apps/viewer/src/update.ts:1187-1196`), so the new path has no entry in `patches`, and an
absent entry renders the same note as a loading one (`apps/viewer/src/view/diffView.ts:119`).
I read both of those; the path derivation (`links.ts:663-664`) is from the inventory search.
The session pane has the same shape (`sessionView.ts:260`).

Smallest change: request the patch and session in `SettledLoadTrace` when the screen is
`Code`. A `Story` test would settle a second trace with one more commit and expect the diff.

### F6. `cairn plan --respec` checks the manifest snapshot, not the derived status (read, not modelled)

`startedOf` (`packages/cli/src/commands/plan.ts:1757-1760`) tests `task.status === "pending"`
on `manifest.json`. That field is only refreshed by `cairn status`. A task that has started
in `events.jsonl` or git, with a stale snapshot, does not block `--respec`.

Smallest change: derive the statuses with `traceOf` there, as `approve` does.

### F7. `cairn plan` writes whole files from copies read minutes earlier (from the inventory, not verified by me)

`prd.md`, `spec.md`, `manifest.json` and `judgments.json` are read at the start of a run and
replaced after model calls and questions (`plan.ts:1963` against `1880`; `1546` against
`1741`; `738-770`). Each replace is atomic; none checks that the file is unchanged. An edit
made in an editor during the run, or a `cairn status` or `cairn judge` in another terminal,
is overwritten.

## 2. Inventory

Kinds: **X** XState machine, **E** explicit tagged enum, **I** implicit.

| Machine                                                                                  | Kind  | Where the state lives                                       | Writers                               |
| ---------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------- | ------------------------------------- |
| Task status                                                                              | X + I | Derived by `core/src/derive.ts` from `events.jsonl` and git | agents, `cairn approve`, git          |
| Manifest status snapshot                                                                 | I     | `manifest.json` `status`                                    | `cairn plan`, `cairn status`          |
| Human gate                                                                               | I     | `humanGate` in the manifest, recomputed in `derive.ts:199`  | plan, every derive                    |
| Section rollup                                                                           | I     | Derived, `core/src/rollup.ts:157`                           | none                                  |
| Task readiness (`canStart`, `waitsOn`)                                                   | I     | Derived, `core/src/relation-index.ts`                       | none                                  |
| Presence room                                                                            | X     | In memory, `core/src/room-machine.ts` (one state)           | every socket                          |
| Presence connection                                                                      | I     | Effect scope in `cli/src/presence.ts:70-107`                | per socket                            |
| Draft statements                                                                         | I     | `Draft:` prefix and id in `prd.md`                          | plan, hand edits, `cairn ids`         |
| Spec section staleness                                                                   | I     | Hashes in `spec.json`, `core/src/replan.ts:266`             | plan                                  |
| `cairn plan` run                                                                         | I     | Which `.cairn/` files exist and how fresh                   | plan, ids, judge, status              |
| Judgments and judge cache                                                                | I     | `judgments.json`                                            | plan, `cairn judge`                   |
| Refine rounds, planner retry                                                             | I     | In memory (`refine.ts`, `planner.ts`)                       | one process                           |
| Run log                                                                                  | I     | `.cairn/runs/<run>/run.jsonl`                               | one process                           |
| Notes                                                                                    | I     | `notes.status` + `resolved_at` in `cairn.db`                | `cairn note`                          |
| `cairn init`                                                                             | I     | `.cairn/` absent, staged, published                         | init                                  |
| Session log reader                                                                       | I     | Fold in `core/src/session.ts:283`                           | none                                  |
| Trace load (`TraceData`)                                                                 | E     | `model.trace`                                               | poll                                  |
| Pending link and address                                                                 | I     | `maybePendingLink`, URL derived by `linkOf`                 | many messages                         |
| Screen and code selection                                                                | E     | `model.screen`                                              | clicks, links                         |
| Patch and session requests                                                               | E     | `model.patches`, `model.sessions`                           | fetch results                         |
| Presence socket (`PresenceConnection`)                                                   | E     | `model.presenceConnection`                                  | socket events                         |
| Divider resize (`Resize`)                                                                | E     | `model.resize`                                              | pointer events                        |
| Diff mount                                                                               | I     | Mutable refs in `viewer/src/diff.ts:484`                    | attribute observer                    |
| Detail trail, search, reader pins, turn highlight, hover, copy feedback, disclosure maps | I     | Option fields in the Model                                  | clicks                                |
| Entitlement usage counter                                                                | I     | `usage` row in D1                                           | every request (no caller yet)         |
| Agent credential                                                                         | I     | `agents.revoked_at`, `last_used_at`                         | `principal.ts:108` only               |
| Sessions, magic links, device codes                                                      | I     | Better Auth tables                                          | the library                           |
| Personal workspace                                                                       | I     | Existence of rows                                           | sign-up hooks, `POST /api/workspaces` |
| Document access epoch, revocations, invitations, grants                                  | I     | D1 columns, no writer yet                                   | none                                  |
| Hosted thread, entitlement status, invitation status                                     | I     | Contract schemas only                                       | none in this repo                     |
| Checked-commit record                                                                    | I     | `cairn-checked` in git's common dir                         | `scripts/gate/gate.ts:131`            |
| Check lock                                                                               | I     | `cairn-check.lock` and `.clearing`                          | every `pnpm check`                    |
| Stack landing                                                                            | I     | PR bases on GitHub, `origin/main`                           | `pnpm land`, GitHub                   |
| Task claim status                                                                        | I     | Derived by `scripts/tasks/report.ts:218`                    | none (claims are out of band)         |
| Board thread open or closed                                                              | I     | Latest reply text, regex or model                           | board posts                           |

Patterns that recur:

- A status plus a nullable timestamp for one fact, with nothing tying them: notes, hosted
  threads, invitations, agents.
- No `CHECK` constraint on any hosted status column.
- `FINISHED = [done, landed]` is defined three times in core and six more in the viewer.
- Read, compute for a while, replace the whole file: every `.cairn/` writer.

## 3. Modelled machines

To rerun, with `tla2tools.jar` from the tlaplus/tlaplus releases:

```sh
java -cp tla2tools.jar tlc2.TLC -config TaskLifecycle.skewed.cfg TaskLifecycle.tla
```

### Task lifecycle (`TaskLifecycle.tla`)

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running: start
  running --> done: finish, not gated
  running --> blocked_on_human: finish, gated
  running --> failed: fail
  failed --> running: start
  blocked_on_human --> done: approve, human only
  done --> blocked_on_human: gate turns on, replay (F4)
  pending --> landed: land
  running --> landed: land
  failed --> landed: land
  blocked_on_human --> landed: land, warns
  done --> landed: land
  landed --> [*]
```

"Warns" is an ignored event with an `illegal-transition` or `non-human-approval` warning
(`derive.ts:124-135`, `175-181`): decided on purpose.

| State            | start   | finish          | fail   | approve | land          | gate turns on        | line with an earlier ts |
| ---------------- | ------- | --------------- | ------ | ------- | ------------- | -------------------- | ----------------------- |
| pending          | running | warns           | warns  | warns   | landed        | no change            | replay                  |
| running          | warns   | done or blocked | failed | warns   | landed        | no change            | replay                  |
| blocked_on_human | warns   | warns           | warns  | done    | landed, warns | no change            | **unspecified** (F1)    |
| failed           | running | warns           | warns  | warns   | landed        | no change            | replay                  |
| done             | warns   | warns           | warns  | warns   | landed        | **unspecified** (F4) | **unspecified** (F1)    |
| landed           | warns   | warns           | warns  | warns   | warns         | no change            | no change               |

Model size: timestamps 1 to 4, up to 3 agent lines, one approver, one task.

| Configuration                        | ApprovalHonoured | GatedDoneIsApproved | DoneIsStable | States               |
| ------------------------------------ | ---------------- | ------------------- | ------------ | -------------------- |
| `TaskLifecycle.cfg`, strict clock    | holds            | holds               | holds        | 954, complete        |
| `TaskLifecycle.ties.cfg`             | **violated**     | not reached         | not reached  | stopped at the trace |
| `TaskLifecycle.skewed.cfg`           | **violated**     | not reached         | not reached  | stopped at the trace |
| `TaskLifecycle.gateflip.cfg`, strict | not reached      | not reached         | **violated** | stopped at the trace |

Intent sources: `approve.ts:39-42`, `derive.ts:143-144`, `task-machine.ts:32-34`.

### Entitlements (`Entitlements.tla`)

```mermaid
stateDiagram-v2
  [*] --> start
  start --> reserved: count under limit, count + 1
  start --> refused: at limit
  reserved --> done: write commits
  reserved --> releasing: write fails
  reserved --> releasing: write commits, reports an error (F2)
  releasing --> done: count - 1, floor 0
  reserved --> dead: isolate dies (F2)
  releasing --> dead: isolate dies or release fails (F2)
```

| State     | write commits | write fails | commits but errors | isolate dies    | release fails                    |
| --------- | ------------- | ----------- | ------------------ | --------------- | -------------------------------- |
| reserved  | done          | releasing   | **unspecified**    | **unspecified** | n/a                              |
| releasing | n/a           | n/a         | n/a                | **unspecified** | **unspecified** (dies, line 183) |

Model size: 3 requests, limit 1, one dimension.

| Configuration                | WithinLimit  | CountCoversDocs | NoLeak       | States               |
| ---------------------------- | ------------ | --------------- | ------------ | -------------------- |
| `Entitlements.cfg`           | holds        | holds           | holds        | 93, complete         |
| `Entitlements.crash.cfg`     | not reached  | not reached     | **violated** | stopped at the trace |
| `Entitlements.ambiguous.cfg` | **violated** | not checked     | not checked  | stopped at the trace |

Intent sources: `entitlements.ts:42-43`, `186-189`.

### Landing (`Land.tla`)

```mermaid
stateDiagram-v2
  [*] --> retarget
  retarget --> retarget: gh edit ok, recorded
  retarget --> push: all retargeted
  retarget --> restore: gh edit fails
  push --> landed: fast-forward
  push --> restore: refused
  restore --> restore: base put back
  restore --> refused: none left
  restore --> restoreFailed: gh edit fails (F3)
  retarget --> killed: interrupt (F3)
  push --> killed: interrupt (F3)
  restore --> killed: interrupt (F3)
```

| Phase    | gh ok  | gh fails                | gh applied, then fails | push refused | interrupt       |
| -------- | ------ | ----------------------- | ---------------------- | ------------ | --------------- |
| retarget | next   | restore                 | **unspecified**        | n/a          | **unspecified** |
| push     | landed | restore                 | n/a                    | restore      | **unspecified** |
| restore  | next   | **unspecified** (stops) | n/a                    | n/a          | **unspecified** |

Model size: 3 pull requests, one other pusher.

| Configuration           | BasesRestoredUnlessLanded | LandedMeansTip | States               |
| ----------------------- | ------------------------- | -------------- | -------------------- |
| `Land.cfg`              | holds                     | holds          | 39, complete         |
| `Land.crash.cfg`        | **violated**              | not reached    | stopped at the trace |
| `Land.ambiguous.cfg`    | **violated**              | not reached    | stopped at the trace |
| `Land.restorefails.cfg` | **violated**              | not reached    | stopped at the trace |

Intent sources: `land.ts:278`, `293`.

## 4. Worth making explicit

- **Notes, hosted threads, invitations**: replace `status` + nullable timestamp with a
  tagged union in the contract (`Open | Resolved{at, by}`), as `TraceData` already is. That
  rules out `open` with a `resolvedAt` and `resolved` without one at decode time.
- **Patch and session entries in the viewer**: absent is a fourth state that renders as
  Loading. Either make the lookup total (a `NotRequested` case that the view shows
  differently) or request on every trace change. F5 is this.
- **Landing**: a small `setupEffect` machine (`retargeting`, `pushing`, `restoring`,
  `landed`, `refused`) with restore as the exit action of the first two, so no path leaves
  them without it. F3 is the three paths that do today.
- **Entitlement reservation**: a reservation row with an id and a created time instead of a
  bare counter, so a release names its reserve and the cron can expire the abandoned ones.
- **`cairn plan` run**: the phases already exist as steps; what is missing is a version
  (a hash read at the start, compared before each replace) so a stale copy is refused
  instead of written.
- **`FINISHED`**: one export in `@cairn/contract`, used by core and the viewer.

## 5. Not covered

- **Found, not modelled:** everything in the inventory except the three above. The next
  ones by risk are the check lock (`scripts/gate/lock.ts`: a clearer stalled for more than
  10 s can remove a live lock), the `.cairn/` whole-file writers (F7), and the viewer's
  pending-link and address logic.
- **Model limits:** one task, one workspace dimension, three pull requests. `adjust`'s
  read-and-retry after a refusal, the merge poll after a push, and warnings were left out.
  Duplicate identical event lines collapse in the model's set; the code warns on the second.
- **Not verified by running code:** no finding was reproduced with a test. F1 to F4 rest on
  a TLC trace plus reading; F5 and F6 on reading; F7 and every other inventory note on the
  search agents' reading.
- **Assumed, not checked:** that D1 can commit and still report an error (F2), and that
  `gh pr edit` can fail after applying (F3).
- **Not searched:** test files (read only for intent), `apps/viewer/prototypes`,
  `.agent_sources`, generated files, and Better Auth's own state handling.
