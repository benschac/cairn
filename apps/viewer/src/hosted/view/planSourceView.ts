import type { DocumentView, GateApproval, RevisionId } from "@prddd/contract/hosted";
import type { TaskId } from "@prddd/contract";
import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Array, DateTime, Option, Record } from "effect";

import { shortSha } from "../../codeView.ts";
import { styleText } from "../../effect-ui/attributes.ts";
import type { Message } from "../../message.ts";
import { labelView } from "../../ui/marks.ts";
import { Opened } from "../directory.ts";
import { PlanSource, PlanSourceMessage, type PlanFacts } from "../plan.ts";
import { planSourceMessage } from "../planSource.ts";
import type { HostedModel } from "../model.ts";
import { HostedRoute, pathOfRoute } from "../route.ts";

// WHICH PRD REVISION A PLAN WAS MADE FROM (spec.hosted-launch.plan-source)
//
// The notice over the spec pane, and the approvals of a task's detail. Both compare revision IDs,
// not text: an edit or a restore makes a new revision, and what was made against an earlier one is
// not current whatever its text says.

/** What an approval's task detail draws for a task: nothing when it has none. */
export type ApprovalsOf = (task: TaskId) => View.Children<Message, never>;

/** The detail of a task when no approvals are known. */
export const NO_APPROVALS: ApprovalsOf = () => [];

/** `revision 4`, or the words for a revision the reader may not see the number of. */
const revisionText = (facts: PlanFacts, id: RevisionId, unknown: string): string =>
  Option.match(Record.get(facts.numbers, id), {
    onNone: () => unknown,
    onSome: (number) => `revision ${number}`,
  });

/** What the notice over the spec pane says, and the revision it links to; none when the plan is current. */
export const planNoticeOf = (
  facts: PlanFacts,
  current: RevisionId,
): Option.Option<{ readonly revision: Option.Option<RevisionId>; readonly text: string }> =>
  Option.match(Option.fromNullOr(facts.record.source.prdRevision), {
    onNone: () =>
      Option.some({
        revision: Option.none<RevisionId>(),
        text: "Plan made from a local draft that was never synced.",
      }),
    onSome: (made) =>
      made === current
        ? Option.none()
        : Option.some({
            // History is the link's target: a reader who may not open it is not sent there.
            revision: Option.liftPredicate(made, (id) => Record.has(facts.numbers, id)),
            text: `Plan made from ${revisionText(facts, made, "an earlier revision")}. The PRD is ${Option.match(
              Record.get(facts.numbers, current),
              { onNone: () => "newer now", onSome: (number) => `now at revision ${number}` },
            )}.`,
          }),
  });

/**
 * The notice over the spec pane, for the PRD the reader shows: the plan was made from an older
 * revision, or from a local draft that was never synced. Nothing when the plan's revision is the
 * current one, and nothing while the facts load, and a line with "Try again" when they did not arrive.
 */
export const planNoticeView = (h: Html.H<Message>, hosted: HostedModel, view: DocumentView) =>
  PlanSource.match(hosted.planSource, {
    Failed: ({ error }) =>
      h.div
        .class("panel")
        .attr("role", "status")
        .attr("data-plan-source", "unchecked")
        .children(
          h.p.children(`Whether the plan is current could not be checked: ${error}`),
          h.button
            .attr("type", "button")
            .class("btn")
            .attr("data-plan-retry", "")
            .on("click", planSourceMessage(PlanSourceMessage.ClickedRetryPlanSource()))
            .children("Try again"),
        ),
    Idle: () => null,
    Loading: () => null,
    Shown: ({ facts }) =>
      Option.match(planNoticeOf(facts, view.current.prd), {
        onNone: () => null,
        onSome: ({ revision, text }) =>
          h.div
            .class("panel")
            .attr("role", "status")
            .attr("data-plan-source", "")
            .children(
              h.p.children(text),
              Array.map(Array.fromOption(revision), (id) =>
                h.a
                  .attr(
                    "href",
                    pathOfRoute(
                      HostedRoute.Revision({
                        params: { document: view.id, revision: id, workspace: view.workspaceId },
                      }),
                    ),
                  )
                  .attr("data-plan-revision", id)
                  .children(`See ${revisionText(facts, id, "that revision")} in history`),
              ),
            ),
      }),
  });

/** What one approval says: its revision, and whether the PRD has been edited since. */
export const approvalTextOf = (
  facts: PlanFacts,
  approval: GateApproval,
  current: RevisionId,
): string => {
  const isCurrent = approval.inputs.prdRevision === current;
  const against = Option.match(Record.get(facts.numbers, approval.inputs.prdRevision), {
    onNone: () => (isCurrent ? "the current PRD revision" : "an earlier PRD revision"),
    onSome: (number) => `PRD revision ${number}`,
  });
  return isCurrent
    ? `Approved against ${against}.`
    : `Approved against ${against}, before the latest edits.`;
};

/** The other inputs an approval was made against, which the detail lists under it. */
const inputsOf = (facts: PlanFacts, approval: GateApproval): ReadonlyArray<string> =>
  Array.appendAll(
    Array.fromOption(
      // Without its number the spec revision is left out: it says nothing of whether it is current.
      Option.flatMap(Option.fromNullOr(approval.inputs.specRevision), (id) =>
        Option.map(Record.get(facts.numbers, id), (number) => `Spec revision ${number}`),
      ),
    ),
    Array.appendAll(
      [`Plan ${approval.inputs.plan}`],
      Array.fromOption(
        Option.map(Option.fromNullOr(approval.inputs.head), (sha) => `Commit ${shortSha(sha)}`),
      ),
    ),
  );

/**
 * The approvals of a task, each with the inputs it was made against. A task nobody approved draws
 * nothing, and so does a PRD whose plan facts have not arrived.
 */
export const approvalsViewOf =
  (h: Html.H<Message>, hosted: HostedModel): ApprovalsOf =>
  (task) =>
    PlanSource.guards.Shown(hosted.planSource) && Opened.guards.Shown(hosted.documents.opened)
      ? approvalsPartView(
          h,
          hosted.planSource.facts,
          hosted.documents.opened.view.current.prd,
          task,
        )
      : [];

const approvalsPartView = (
  h: Html.H<Message>,
  facts: PlanFacts,
  current: RevisionId,
  task: TaskId,
): View.Children<Message, never> =>
  Array.match(
    Array.filter(facts.approvals, (approval) => approval.task === task),
    {
      onEmpty: () => [],
      onNonEmpty: (approvals) => [
        h.section
          .attr("data-detail-part", "approvals")
          .attr("style", styleText({ "margin-top": "16px" }))
          .children(
            labelView(h, "Approvals"),
            h.ul.children(
              Array.map(approvals, (approval) =>
                h.li
                  .key(`${approval.by.name}-${DateTime.formatIso(approval.at)}`)
                  .attr(
                    "data-approval",
                    approval.inputs.prdRevision === current ? "current" : "older",
                  )
                  .children(
                    h.p.children(approvalTextOf(facts, approval, current)),
                    h.p.children(
                      `${approval.by.name}, ${DateTime.formatIso(approval.at)} · ${Array.join(inputsOf(facts, approval), " · ")}`,
                    ),
                  ),
              ),
            ),
          ),
      ],
    },
  );
