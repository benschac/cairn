---------------------------- MODULE TaskLifecycle ----------------------------
(* One task's derived status: the fold of .cairn/events.jsonl through the     *)
(* task machine, plus `cairn approve` and git landing. Models what the code   *)
(* does, for one task.                                                        *)
(*                                                                            *)
(*   packages/core/src/task-machine.ts:28-51   the transitions                *)
(*   packages/core/src/derive.ts:78-86         EventOrder (the sort)          *)
(*   packages/core/src/derive.ts:95-110        machineEventOf                 *)
(*   packages/core/src/derive.ts:170-193       step (an ignored event warns)  *)
(*   packages/core/src/derive.ts:229-243       landOn                         *)
(*   packages/cli/src/commands/approve.ts:44-90  check, then append           *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  MaxTs,           \* timestamps are 1..MaxTs
  MaxAgentEvents,  \* how many lines agents may append
  Clock,           \* "strict": every new ts is later than every ts in the log
                   \* "ties":   a new ts may equal the latest one (same millisecond)
                   \* "skewed": any ts (two machines, or a line written late)
                   \* "approverBehind": agents are strict, the approver's clock is any ts
  ApproveAfterLast,\* TRUE: approve stamps just after the task's latest event (the F1 fix)
  GateFlips,       \* TRUE: a later commit may turn the gate on (derive.ts:199-217)
  InitiallyGated

VARIABLES
  log,       \* the set of event lines; line order never matters (derive.ts:329)
  gated,     \* effectiveGate(...).required, recomputed on every derive
  landed,    \* a commit with the task's trailer is on the base branch
  pc,        \* the `cairn approve` process: "idle" or "checked"
  approved   \* approve passed its guard and appended its line

vars == <<log, gated, landed, pc, approved>>

AgentStatuses == {"running", "blocked_on_human", "failed", "done"}

\* derive.ts:67-71, the position in TaskStatus.literals
Rank(s) == CASE s = "running" -> 1
             [] s = "blocked_on_human" -> 2
             [] s = "failed" -> 3
             [] s = "done" -> 4

\* derive.ts:81, Order.String on the actor: "agent:..." sorts before "human:..."
WhoRank(w) == IF w = "agent" THEN 0 ELSE 1

\* derive.ts:78-86
Before(a, b) ==
  \/ a.ts < b.ts
  \/ a.ts = b.ts /\ Rank(a.st) < Rank(b.st)
  \/ a.ts = b.ts /\ a.st = b.st /\ WhoRank(a.who) < WhoRank(b.who)

First(S) == CHOOSE e \in S : \A f \in S \ {e} : Before(e, f)

\* derive.ts:95-110
MachineEvent(e, cur) ==
  CASE e.st = "running" -> "start"
    [] e.st = "done" ->
         IF cur = "blocked_on_human" /\ e.who = "human" THEN "approve" ELSE "finish"
    [] e.st = "blocked_on_human" -> "finish"
    [] e.st = "failed" -> "fail"

\* task-machine.ts:28-51; anything else leaves the status and warns (derive.ts:175-181)
Transition(cur, ev) ==
  CASE cur = "pending" /\ ev = "start" -> "running"                 \* task-machine.ts:40
    [] cur = "failed" /\ ev = "start" -> "running"                  \* task-machine.ts:36
    [] cur = "running" /\ ev = "finish" ->
         IF gated THEN "blocked_on_human" ELSE "done"               \* task-machine.ts:45-47
    [] cur = "running" /\ ev = "fail" -> "failed"                   \* task-machine.ts:44
    [] cur = "blocked_on_human" /\ ev = "approve" -> "done"         \* task-machine.ts:30
    [] OTHER -> cur

RECURSIVE Fold(_, _)
Fold(S, cur) ==
  IF S = {} THEN cur
  ELSE LET e == First(S) IN Fold(S \ {e}, Transition(cur, MachineEvent(e, cur)))

\* derive.ts:344-353: fold the sorted events, then land if git says so
Status == IF landed THEN "landed" ELSE Fold(log, "pending")

LastTs ==
  IF log = {} THEN 0
  ELSE LET T == {e.ts : e \in log} IN CHOOSE t \in T : \A u \in T : u <= t

Stamps ==
  CASE Clock = "strict" -> {t \in 1..MaxTs : t > LastTs}
    [] Clock = "ties" -> {t \in 1..MaxTs : t >= LastTs}
    [] Clock = "skewed" -> 1..MaxTs
    [] Clock = "approverBehind" -> {t \in 1..MaxTs : t > LastTs}

\* approve.ts:80-84. Before the fix: the approver's own clock. After: later than every event.
ApproveStamps ==
  IF ApproveAfterLast THEN {LastTs + 1}
  ELSE IF Clock = "approverBehind" THEN 1..MaxTs
  ELSE Stamps

Init ==
  /\ log = {}
  /\ gated = InitiallyGated
  /\ landed = FALSE
  /\ pc = "idle"
  /\ approved = FALSE

\* An agent or the orchestrator appends a line. Nothing validates it against the status.
AgentWrites ==
  /\ Cardinality({e \in log : e.who = "agent"}) < MaxAgentEvents
  /\ \E t \in Stamps, s \in AgentStatuses :
       log' = log \cup {[ts |-> t, st |-> s, who |-> "agent"]}
  /\ UNCHANGED <<gated, landed, pc, approved>>

\* approve.ts:46-61: derive, refuse unless blocked_on_human
ApproveChecks ==
  /\ pc = "idle"
  /\ Status = "blocked_on_human"
  /\ pc' = "checked"
  /\ UNCHANGED <<log, gated, landed, approved>>

\* approve.ts:80-90: a separate step, with the writer's own clock (line 84)
ApproveAppends ==
  /\ pc = "checked"
  /\ \E t \in ApproveStamps :
       log' = log \cup {[ts |-> t, st |-> "done", who |-> "human"]}
  /\ pc' = "idle"
  /\ approved' = TRUE
  /\ UNCHANGED <<gated, landed>>

\* derive.ts:229-243
GitLands ==
  /\ ~landed
  /\ landed' = TRUE
  /\ UNCHANGED <<log, gated, pc, approved>>

\* derive.ts:206-216: a new commit touches a gated path; the gate is never dropped
GateTurnsOn ==
  /\ GateFlips
  /\ ~gated
  /\ gated' = TRUE
  /\ UNCHANGED <<log, landed, pc, approved>>

\* landed is final (task-machine.ts:38); a run that is out of timestamps also stops
Finished == (landed \/ Stamps = {} \/ ApproveStamps = {}) /\ UNCHANGED vars

Next == AgentWrites \/ ApproveChecks \/ ApproveAppends \/ GitLands \/ GateTurnsOn \/ Finished

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
  /\ log \subseteq [ts : 1..(MaxTs + 4), st : AgentStatuses, who : {"agent", "human"}]
  /\ gated \in BOOLEAN
  /\ landed \in BOOLEAN
  /\ pc \in {"idle", "checked"}
  /\ approved \in BOOLEAN

\* Intent, approve.ts:39-41: approve "returns the task's new derived status" for a task
\* that was waiting on a human. Once a human's approval is recorded the task is approved.
ApprovalHonoured == approved => Status \in {"done", "landed"}

\* Intent, derive.ts:143-144: "a gated task reaches `done` only through `approve`".
GatedDoneIsApproved ==
  (gated /\ Status = "done") => \E e \in log : e.who = "human" /\ e.st = "done"

\* Intent, task-machine.ts:32-34: done leaves only by landing.
DoneIsStable == [][Status = "done" => Status' \in {"done", "landed"}]_vars
=============================================================================
