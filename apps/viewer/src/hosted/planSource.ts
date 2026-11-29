import type { DocumentView } from "@prddd/contract/hosted";
import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Option, Record, Result, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import type { Return } from "../update.ts";
import { fetchApprovals, fetchPlanRecord, fetchRevisions } from "./api.ts";
import { Opened } from "./directory.ts";
import { HostedMessage } from "./message.ts";
import type { HostedModel } from "./model.ts";
import { PlanSource, PlanSourceMessage } from "./plan.ts";

// WHICH PRD REVISION A PLAN WAS MADE FROM (spec.hosted-launch.plan-source)
//
// The Commands and the update of the plan-source notice and the approvals of the task detail; `plan.ts`
// has the Model and Messages.

/** A fact of the plan's source, as the hosted Message that carries it. */
export const planSourceMessage = (message: PlanSourceMessage) =>
  hostedMessage(HostedMessage.PlanSource({ message }));

// COMMANDS

/**
 * Asks for the plan's record, the revisions of both kinds and the approvals. Only the record is
 * needed: a reader who may not open history gets no numbers and a reader of a room that sends
 * no approvals gets none, and the notice and the notes say what they can without them.
 */
export const LoadPlanSource = Command.make(
  "LoadPlanSource",
  { args: { document: Schema.String }, mode: "switch" },
  ({ document }) =>
    Effect.all(
      {
        approvals: Effect.orElseSucceed(fetchApprovals(document), () => []),
        prds: Effect.orElseSucceed(fetchRevisions(document, "prd"), () => []),
        record: fetchPlanRecord(document),
        specs: Effect.orElseSucceed(fetchRevisions(document, "spec"), () => []),
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(({ approvals, prds, record, specs }) => ({
        approvals,
        numbers: Record.fromEntries(
          Array.map(Array.appendAll(prds, specs), (revision) => [revision.id, revision.number]),
        ),
        record,
      })),
      Effect.result,
      Effect.map((result) =>
        planSourceMessage(PlanSourceMessage.SettledLoadPlanSource({ document, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

// THE MODEL

const withPlanSource = (hosted: HostedModel, planSource: PlanSource): HostedModel =>
  UiStruct.evolve(hosted, { planSource: () => planSource });

/** The PRD the plan source is for, when it has asked for one. */
const documentOf = (planSource: PlanSource): Option.Option<string> =>
  PlanSource.match(planSource, {
    Failed: ({ document }) => Option.some(document),
    Idle: () => Option.none(),
    Loading: ({ document }) => Option.some(document),
    Shown: ({ document }) => Option.some(document),
  });

/** The PRD the reader shows, when it has a plan to ask about. */
const plannedOf = (hosted: HostedModel): Option.Option<DocumentView> =>
  Option.filter(
    Option.map(
      Option.liftPredicate(hosted.documents.opened, Opened.guards.Shown),
      ({ view }) => view,
    ),
    (view) => view.hasPlan,
  );

/**
 * After any update: the plan's facts are asked for when the reader shows a PRD that has a plan and
 * none are held for it, and dropped when it shows no such PRD. It reads the Model the update made,
 * so the screens that open a PRD do not call it.
 */
export const planSourceFollowed = (returned: Return): Return =>
  Option.match(returned.model.maybeHosted, {
    onNone: () => returned,
    onSome: (hosted) =>
      Option.match(plannedOf(hosted), {
        onNone: () =>
          PlanSource.guards.Idle(hosted.planSource)
            ? returned
            : UiStruct.evolve(returned, {
                model: (model) =>
                  UiStruct.evolve(model, {
                    maybeHosted: () => Option.some(withPlanSource(hosted, PlanSource.Idle())),
                  }),
              }),
        onSome: ({ id }) =>
          Option.contains(documentOf(hosted.planSource), id)
            ? returned
            : {
                commands: Array.append(
                  Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []),
                  LoadPlanSource.make({ document: id }),
                ),
                model: UiStruct.evolve(returned.model, {
                  maybeHosted: () =>
                    Option.some(withPlanSource(hosted, PlanSource.Loading({ document: id }))),
                }),
              },
      }),
  });

// THE MESSAGES

/** The facts of `document` asked for again. */
const retried = (model: Model, hosted: HostedModel, document: string): Return => ({
  commands: [LoadPlanSource.make({ document })],
  model: UiStruct.evolve(model, {
    maybeHosted: () => Option.some(withPlanSource(hosted, PlanSource.Loading({ document }))),
  }),
});

/** What a Message of the plan's source does. An answer for a PRD that is not the one asked for leaves the Model alone. */
export const planSourceUpdated = (
  model: Model,
  hosted: HostedModel,
  message: PlanSourceMessage,
): Return =>
  PlanSourceMessage.match(message, {
    ClickedRetryPlanSource: () =>
      PlanSource.guards.Failed(hosted.planSource)
        ? retried(model, hosted, hosted.planSource.document)
        : { model },
    SettledLoadPlanSource: ({ document, result }) =>
      PlanSource.guards.Loading(hosted.planSource) && hosted.planSource.document === document
        ? {
            model: UiStruct.evolve(model, {
              maybeHosted: () =>
                Option.some(
                  withPlanSource(
                    hosted,
                    Result.match(result, {
                      onFailure: (error) => PlanSource.Failed({ document, error }),
                      onSuccess: (facts) => PlanSource.Shown({ document, facts }),
                    }),
                  ),
                ),
            }),
          }
        : { model },
  });
