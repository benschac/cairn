---------------------------- MODULE Entitlements ----------------------------
(* The hosted usage counter and withReservation, for one workspace and one   *)
(* dimension (say `prds`). Models what the code does.                        *)
(*                                                                           *)
(*   apps/hosted/src/entitlements.ts:45-62    change: one conditional UPDATE *)
(*   apps/hosted/src/entitlements.ts:176-184  release, clamped at zero       *)
(*   apps/hosted/src/entitlements.ts:191-199  withReservation                *)
(*                                                                           *)
(* Not modelled: adjust's read-and-retry after a refusal (lines 149-167),    *)
(* which only chooses the error to report, and several dimensions at once.   *)
EXTENDS Naturals

CONSTANTS
  Requests,         \* concurrent Worker requests, each creating one document
  Limit,            \* the plan's allowance
  Crashes,          \* TRUE: an isolate may die between two statements
  AmbiguousCommit   \* TRUE: D1 may commit the write and still report an error

VARIABLES
  count,  \* usage.prds
  docs,   \* documents that exist: the rows the reservation paid for
  pc

vars == <<count, docs, pc>>

Init ==
  /\ count = 0
  /\ docs = 0
  /\ pc = [r \in Requests |-> "start"]

\* entitlements.ts:49-61: increments only when under the limit, atomically
Reserve(r) ==
  /\ pc[r] = "start"
  /\ IF count < Limit
       THEN count' = count + 1 /\ pc' = [pc EXCEPT ![r] = "reserved"]
       ELSE count' = count /\ pc' = [pc EXCEPT ![r] = "refused"]
  /\ UNCHANGED docs

\* entitlements.ts:197: `use` succeeds
WriteCommits(r) ==
  /\ pc[r] = "reserved"
  /\ docs' = docs + 1
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED count

\* entitlements.ts:197: `use` fails and wrote nothing; onError runs release
WriteFails(r) ==
  /\ pc[r] = "reserved"
  /\ pc' = [pc EXCEPT ![r] = "releasing"]
  /\ UNCHANGED <<count, docs>>

\* entitlements.ts:197: `use` fails or dies after D1 committed (a lost acknowledgement)
WriteCommitsButErrors(r) ==
  /\ AmbiguousCommit
  /\ pc[r] = "reserved"
  /\ docs' = docs + 1
  /\ pc' = [pc EXCEPT ![r] = "releasing"]
  /\ UNCHANGED count

\* entitlements.ts:50, 181-183: max(count - 1, 0)
Release(r) ==
  /\ pc[r] = "releasing"
  /\ count' = IF count > 0 THEN count - 1 ELSE 0
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED docs

\* The isolate is killed (CPU or time limit, deploy) after reserve, or the release
\* statement itself fails and dies (entitlements.ts:183 orDie). Effect.uninterruptible
\* (line 194) does not survive the process.
Dies(r) ==
  /\ Crashes
  /\ pc[r] \in {"reserved", "releasing"}
  /\ pc' = [pc EXCEPT ![r] = "dead"]
  /\ UNCHANGED <<count, docs>>

Settled == \A r \in Requests : pc[r] \in {"done", "refused", "dead"}

Finished == Settled /\ UNCHANGED vars

Next ==
  \/ \E r \in Requests :
       Reserve(r) \/ WriteCommits(r) \/ WriteFails(r) \/ WriteCommitsButErrors(r)
         \/ Release(r) \/ Dies(r)
  \/ Finished

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
  /\ count \in Nat
  /\ docs \in Nat
  /\ pc \in [Requests -> {"start", "reserved", "releasing", "done", "refused", "dead"}]

\* Intent, entitlements.ts:42-43: a reservation is refused at the limit, so a workspace
\* never holds more than its plan allows.
WithinLimit == docs <= Limit

\* Intent, entitlements.ts:186-189: the count covers every write D1 committed.
CountCoversDocs == count >= docs

\* Intent, entitlements.ts:187-188: a failed write gives its reservation back.
NoLeak == Settled => count <= docs
=============================================================================
