import { UiSchema } from "@effect/ui";
import { Schema } from "effect";

// THE MODEL AND MESSAGES OF THE LINKS BETWEEN PRDS (spec.hosted-launch.links-between-prds)
//
// `HostedModel.docLinks` is one field and `HostedMessage.DocLinks` one case, so this screen shares
// nothing else with the others. Its Commands and update are in `docLinksUpdate.ts`, its views in
// `view/backlinksView.ts`.

import { Backlink, ResolvedLink } from "@prddd/contract/hosted";
export { Backlink, ResolvedLink };

/** What both routes answered for a PRD. */
export const LinkFacts = Schema.Struct({
  backlinks: Schema.Array(Backlink),
  links: Schema.Array(ResolvedLink),
});
export type LinkFacts = typeof LinkFacts.Type;

/** What the renderer draws a `doc:` link as: the route of a readable PRD, or the chip of one that is not. */
export const DocLinkTarget = UiSchema.TaggedEnum({
  Readable: { path: Schema.String, title: Schema.String },
  Unavailable: {},
});
export type DocLinkTarget = typeof DocLinkTarget.Type;

/** A backlink as the list draws it: where it goes, its title, and the section that links. */
export const BacklinkItem = Schema.Struct({
  path: Schema.String,
  sectionTitle: Schema.NullOr(Schema.String),
  title: Schema.String,
});
export type BacklinkItem = typeof BacklinkItem.Type;

/** The links of the PRD the reader shows, as they load: each `doc:` href by what it resolved to. */
export const DocLinks = UiSchema.TaggedEnum({
  Failed: { document: Schema.String, error: Schema.String },
  Idle: {},
  Loading: { document: Schema.String },
  Shown: {
    backlinks: Schema.Array(BacklinkItem),
    document: Schema.String,
    links: Schema.Record(Schema.String, DocLinkTarget),
  },
});
export type DocLinks = typeof DocLinks.Type;

/** A hosted build that has asked for no links. */
export const NO_DOC_LINKS: DocLinks = DocLinks.Idle();

/** What the renderer is given while no link has resolved. */
export const NO_RESOLVED: Readonly<Record<string, DocLinkTarget>> = {};

/** What happens to the links, named as a fact. */
export const DocLinksMessage = UiSchema.TaggedEnum({
  /** "Try again" under the note that says the links could not be loaded. */
  ClickedRetryDocLinks: {},
  /** The links and the backlinks of a PRD, or why they did not arrive. */
  SettledLoadDocLinks: {
    document: Schema.String,
    result: Schema.Result(LinkFacts, Schema.String),
  },
});
export type DocLinksMessage = typeof DocLinksMessage.Type;
