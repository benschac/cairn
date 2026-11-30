import { Schema } from "effect";

/**
 * One `doc:` link of the PRD as `GET /api/documents/:id/links` answers it: a target the caller
 * can read, or one they cannot, which says nothing else of it.
 */
export const ResolvedLink = Schema.Union([
  Schema.Struct({
    excerpt: Schema.String,
    href: Schema.String,
    sectionTitle: Schema.NullOr(Schema.String),
    state: Schema.Literal("readable"),
    title: Schema.String,
    /** The workspace the target is in; the spec's reply does not name one, so a reply without it means the PRD's own. */
    workspaceId: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ href: Schema.String, state: Schema.Literal("unavailable") }),
]);
export type ResolvedLink = typeof ResolvedLink.Type;

/** One PRD that links here, as `GET /api/documents/:id/backlinks` answers it. */
export const Backlink = Schema.Struct({
  id: Schema.String,
  section: Schema.NullOr(Schema.String),
  sectionTitle: Schema.NullOr(Schema.String),
  title: Schema.String,
  /** The workspace the source is in; none means the PRD's own. */
  workspaceId: Schema.optionalKey(Schema.String),
});
export type Backlink = typeof Backlink.Type;
