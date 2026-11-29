-------------------------------- MODULE Land --------------------------------
(* `pnpm land --push` after the stack passed its checks: retarget each pull  *)
(* request to main, push the tip, restore the bases if the push is refused.  *)
(* Models what the code does.                                                *)
(*                                                                           *)
(*   scripts/land/land.ts:275-276  setBase: one `gh pr edit` per pull request *)
(*   scripts/land/land.ts:279-284  restore                                    *)
(*   scripts/land/land.ts:285-292  the retarget loop, recorded after success  *)
(*   scripts/land/land.ts:294      git push tip:refs/heads/main, no force     *)
(*   scripts/land/land.ts:295-299  restore on CommandFailed or PlatformError  *)
(*                                                                           *)
(* Not modelled: the merge poll after the push (lines 305-324).              *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  N,               \* pull requests whose base is not main
  Crashes,         \* TRUE: the process may be interrupted or killed between calls
  GhAmbiguous,     \* TRUE: `gh pr edit` may fail after GitHub applied the change
  RestoreCanFail   \* TRUE: a `gh pr edit` inside restore may fail

VARIABLES
  base,      \* each pull request's base on GitHub: "parent" or "main"
  recorded,  \* the Ref `retargeted` (land.ts:277)
  main,      \* origin/main: "old" (as planned), "tip" (landed), "other" (someone pushed)
  pc,
  i          \* the retarget loop's position

vars == <<base, recorded, main, pc, i>>

Pulls == 1..N

Init ==
  /\ base = [p \in Pulls |-> "parent"]
  /\ recorded = {}
  /\ main = "old"
  /\ pc = "retarget"
  /\ i = 1

\* land.ts:288-289
RetargetOk ==
  /\ pc = "retarget" /\ i <= N
  /\ base' = [base EXCEPT ![i] = "main"]
  /\ recorded' = recorded \cup {i}
  /\ i' = i + 1
  /\ UNCHANGED <<main, pc>>

\* land.ts:288, 296: gh fails and changed nothing
RetargetFails ==
  /\ pc = "retarget" /\ i <= N
  /\ pc' = "restore"
  /\ UNCHANGED <<base, recorded, main, i>>

\* land.ts:288-289: gh exits non-zero (a timeout) after GitHub moved the base;
\* the Ref.update never runs
RetargetAppliedButFails ==
  /\ GhAmbiguous
  /\ pc = "retarget" /\ i <= N
  /\ base' = [base EXCEPT ![i] = "main"]
  /\ pc' = "restore"
  /\ UNCHANGED <<recorded, main, i>>

RetargetDone ==
  /\ pc = "retarget" /\ i > N
  /\ pc' = "push"
  /\ UNCHANGED <<base, recorded, main, i>>

\* land.ts:294: a fast-forward of the main the plan saw
PushOk ==
  /\ pc = "push" /\ main = "old"
  /\ main' = "tip"
  /\ pc' = "landed"
  /\ UNCHANGED <<base, recorded, i>>

\* land.ts:294-297: not a fast-forward, or the pre-push hook refuses the tip
PushRefused ==
  /\ pc = "push"
  /\ pc' = "restore"
  /\ UNCHANGED <<base, recorded, main, i>>

Lowest(S) == CHOOSE p \in S : \A q \in S : p <= q

\* land.ts:282: in order, one gh call each
RestoreOne ==
  /\ pc = "restore" /\ recorded # {}
  /\ LET p == Lowest(recorded) IN
       /\ base' = [base EXCEPT ![p] = "parent"]
       /\ recorded' = recorded \ {p}
  /\ UNCHANGED <<main, pc, i>>

\* land.ts:283
RestoreDone ==
  /\ pc = "restore" /\ recorded = {}
  /\ pc' = "refused"
  /\ UNCHANGED <<base, recorded, main, i>>

\* land.ts:282: forEach stops at the first failure; the rest stay on main
RestoreFails ==
  /\ RestoreCanFail
  /\ pc = "restore" /\ recorded # {}
  /\ pc' = "restoreFailed"
  /\ UNCHANGED <<base, recorded, main, i>>

\* Ctrl-C, SIGKILL or a closed terminal. An interrupt is neither CommandFailed
\* nor PlatformError (land.ts:295-299), so restore does not run.
Dies ==
  /\ Crashes
  /\ pc \in {"retarget", "push", "restore"}
  /\ pc' = "killed"
  /\ UNCHANGED <<base, recorded, main, i>>

\* Another push reaches main while this run works
OtherPush ==
  /\ main = "old"
  /\ pc \in {"retarget", "push"}
  /\ main' = "other"
  /\ UNCHANGED <<base, recorded, pc, i>>

Stopped == pc \in {"landed", "refused", "restoreFailed", "killed"}

Finished == Stopped /\ UNCHANGED vars

Next ==
  \/ RetargetOk \/ RetargetFails \/ RetargetAppliedButFails \/ RetargetDone
  \/ PushOk \/ PushRefused
  \/ RestoreOne \/ RestoreDone \/ RestoreFails
  \/ Dies \/ OtherPush \/ Finished

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
  /\ base \in [Pulls -> {"parent", "main"}]
  /\ recorded \subseteq Pulls
  /\ main \in {"old", "tip", "other"}
  /\ pc \in {"retarget", "push", "restore", "landed", "refused", "restoreFailed", "killed"}
  /\ i \in 1..(N + 1)

\* Intent, land.ts:278: "Puts back every base branch already moved to main, then
\* reports why nothing landed." A run that did not land leaves every base as it was.
BasesRestoredUnlessLanded ==
  (Stopped /\ pc # "landed") => \A p \in Pulls : base[p] = "parent"

\* Intent, land.ts:293: the push only ever fast-forwards main to the tip.
LandedMeansTip == (pc = "landed") <=> (main = "tip")
=============================================================================
