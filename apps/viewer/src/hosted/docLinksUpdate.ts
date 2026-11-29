import { Command, UiStruct } from "@effect/ui";
import { Array, Effect, Option, Record, Result, Schema, String, pipe } from "effect";
import { FetchHttpClient } from "effect/http";

import { hostedMessage } from "../message.ts";
import type { Model } from "../model.ts";
import type { Return } from "../update.ts";
import { fetchBacklinks, fetchDocLinks } from "./api.ts";
import { Opened } from "./directory.ts";
import {
  DocLinkTarget,
  DocLinks,
  DocLinksMessage,
  type BacklinkItem,
  type LinkFacts,
} from "./docLinks.ts";
import { readerRoute } from "./documents.ts";
import { HostedMessage } from "./message.ts";
import type { HostedModel } from "./model.ts";
import { pathOfRoute } from "./route.ts";

// THE LINKS BETWEEN PRDS (spec.hosted-launch.links-between-prds)
//
// The Commands and the update of the resolved `doc:` links and the backlinks of the PRD the reader
// shows; `docLinks.ts` has the Model and Messages.

/** A fact of the links, as the hosted Message that carries it. */
export const docLinksMessage = (message: DocLinksMessage) =>
  hostedMessage(HostedMessage.DocLinks({ message }));

// COMMANDS

/** Asks for what the PRD's `doc:` links resolve to and for the PRDs that link to it. */
export const LoadDocLinks = Command.make(
  "LoadDocLinks",
  { args: { document: Schema.String }, mode: "switch" },
  ({ document }) =>
    Effect.all(
      { backlinks: fetchBacklinks(document), links: fetchDocLinks(document) },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.result,
      Effect.map((result) =>
        docLinksMessage(DocLinksMessage.SettledLoadDocLinks({ document, result })),
      ),
      Effect.provide(FetchHttpClient.layer),
    ),
);

// THE MODEL

const withDocLinks = (hosted: HostedModel, docLinks: DocLinks): HostedModel =>
  UiStruct.evolve(hosted, { docLinks: () => docLinks });

const modelWith = (model: Model, hosted: HostedModel, docLinks: DocLinks): Model =>
  UiStruct.evolve(model, {
    maybeHosted: () => Option.some(withDocLinks(hosted, docLinks)),
  });

/** The PRD the links are for, when they have been asked for. */
const documentOf = (docLinks: DocLinks): Option.Option<string> =>
  DocLinks.match(docLinks, {
    Failed: ({ document }) => Option.some(document),
    Idle: () => Option.none(),
    Loading: ({ document }) => Option.some(document),
    Shown: ({ document }) => Option.some(document),
  });

/** The PRD the reader shows. */
const shownOf = (hosted: HostedModel) =>
  Option.map(
    Option.liftPredicate(hosted.documents.opened, Opened.guards.Shown),
    ({ view }) => view,
  );

/**
 * After any update: the links are asked for when the reader shows a PRD and none are held for it,
 * and dropped when it shows none. It reads the Model the update made, so the screens that open a
 * PRD do not call it.
 */
export const docLinksFollowed = (returned: Return): Return =>
  Option.match(returned.model.maybeHosted, {
    onNone: () => returned,
    onSome: (hosted) =>
      Option.match(shownOf(hosted), {
        onNone: () =>
          DocLinks.guards.Idle(hosted.docLinks)
            ? returned
            : UiStruct.evolve(returned, {
                model: (model) => modelWith(model, hosted, DocLinks.Idle()),
              }),
        onSome: ({ id }) =>
          Option.contains(documentOf(hosted.docLinks), id)
            ? returned
            : {
                commands: Array.append(
                  Option.getOrElse(Option.fromUndefinedOr(returned.commands), () => []),
                  LoadDocLinks.make({ document: id }),
                ),
                model: modelWith(returned.model, hosted, DocLinks.Loading({ document: id })),
              },
      }),
  });

// THE MESSAGES

/** The address a PRD's reader is at, at the section when one is named. */
const readerPathOf = (
  workspace: string,
  id: string,
  title: string,
  maybeSection: Option.Option<string>,
) =>
  pathOfRoute(
    readerRoute(
      workspace,
      { id, title },
      Option.match(maybeSection, { onNone: () => "", onSome: (section) => `section/${section}` }),
    ),
  );

/** The document, and the section, a `doc:<DocumentId>[#<SectionId>]` href names. */
const targetOfHref = (href: string) =>
  pipe(
    href,
    String.match(/^doc:(doc_[a-z0-9]{12})(?:#(.+))?$/u),
    Option.flatMap((matched) =>
      Option.map(Array.get(matched, 1), (id) => ({
        id,
        maybeSection: Option.flatMap(Array.get(matched, 2), Option.fromUndefinedOr),
      })),
    ),
  );

/** What the reader draws for each link, and what the list draws for each backlink, in `workspace` unless a reply names another. */
const shownFrom = (document: string, workspace: string, facts: LinkFacts): DocLinks =>
  DocLinks.Shown({
    backlinks: Array.map(facts.backlinks, (backlink): BacklinkItem => ({
      path: readerPathOf(
        Option.getOrElse(Option.fromUndefinedOr(backlink.workspaceId), () => workspace),
        backlink.id,
        backlink.title,
        Option.fromNullOr(backlink.section),
      ),
      sectionTitle: backlink.sectionTitle,
      title: backlink.title,
    })),
    document,
    links: Record.fromEntries(
      Array.map(facts.links, (link) => [
        link.href,
        link.state === "readable"
          ? Option.match(targetOfHref(link.href), {
              onNone: () => DocLinkTarget.Unavailable(),
              onSome: ({ id, maybeSection }) =>
                DocLinkTarget.Readable({
                  path: readerPathOf(
                    Option.getOrElse(Option.fromUndefinedOr(link.workspaceId), () => workspace),
                    id,
                    link.title,
                    maybeSection,
                  ),
                  title: link.title,
                }),
            })
          : DocLinkTarget.Unavailable(),
      ]),
    ),
  });

/** The links asked for again. */
const retried = (model: Model, hosted: HostedModel, document: string): Return => ({
  commands: [LoadDocLinks.make({ document })],
  model: modelWith(model, hosted, DocLinks.Loading({ document })),
});

/** What a Message of the links does. An answer for a PRD that is not the one asked for leaves the Model alone. */
export const docLinksUpdated = (
  model: Model,
  hosted: HostedModel,
  message: DocLinksMessage,
): Return =>
  DocLinksMessage.match(message, {
    ClickedRetryDocLinks: () =>
      DocLinks.guards.Failed(hosted.docLinks)
        ? retried(model, hosted, hosted.docLinks.document)
        : { model },
    SettledLoadDocLinks: ({ document, result }) =>
      DocLinks.guards.Loading(hosted.docLinks) && hosted.docLinks.document === document
        ? {
            model: modelWith(
              model,
              hosted,
              Result.match(result, {
                onFailure: (error) => DocLinks.Failed({ document, error }),
                onSuccess: (facts) =>
                  Option.match(shownOf(hosted), {
                    onNone: () => DocLinks.Idle(),
                    onSome: (view) => shownFrom(document, view.workspaceId, facts),
                  }),
              }),
            ),
          }
        : { model },
  });
