import { Array, Schema, String } from "effect";

/**
 * Regex source for a lowercase kebab-case name, such as `cairn-mvp` or `v2-on-cloudflare`.
 * A pattern, not `String.kebabCase(s) === s`: that function converts and does not test. It
 * splits a letter from a digit (`v2` becomes `v-2`) and keeps letters outside ASCII.
 */
export const KEBAB = "[a-z0-9]+(?:-[a-z0-9]+)*";

/** A lowercase kebab-case name, such as `cairn-mvp`. */
export const Slug = Schema.String.check(Schema.isPattern(new RegExp(`^${KEBAB}$`, "u"))).pipe(
  Schema.brand("Slug"),
);
export type Slug = typeof Slug.Type;

/**
 * An id under `prefix`: one or more `.`-separated lowercase kebab-case segments. `suffix` is
 * regex source for what follows the id, such as `#r\d+` for a requirement in a section.
 */
export const sectionPattern = (prefix: string, suffix = "") =>
  new RegExp(globalThis.String.raw`^${prefix}(?:\.${KEBAB})+${suffix}$`, "u");

export const SECTION_ID = sectionPattern("(?:prd|spec)");

export const SectionId = Schema.String.check(Schema.isPattern(SECTION_ID)).pipe(
  Schema.brand("SectionId"),
);
export type SectionId = typeof SectionId.Type;

export const SectionPrefix = Schema.Literals(["prd", "spec"]);
export type SectionPrefix = typeof SectionPrefix.Type;

export const PrdSectionId = Schema.String.check(Schema.isPattern(sectionPattern("prd"))).pipe(
  Schema.brand("PrdSectionId"),
);
export type PrdSectionId = typeof PrdSectionId.Type;

export const SpecSectionId = Schema.String.check(Schema.isPattern(sectionPattern("spec"))).pipe(
  Schema.brand("SpecSectionId"),
);
export type SpecSectionId = typeof SpecSectionId.Type;

/**
 * The id of a done-when statement in the PRD: the id of the section or list item that owns it,
 * `#v` and a version number, such as `prd.saved-views#v1`.
 */
export const StatementId = Schema.String.check(
  Schema.isPattern(sectionPattern("prd", "#v[1-9]\\d*")),
).pipe(Schema.brand("StatementId"));
export type StatementId = typeof StatementId.Type;

const decodePrdSectionId = Schema.decodeSync(PrdSectionId);

/** The section or list item a statement belongs to: what comes before `#v`. */
export const ownerOf = (id: StatementId): PrdSectionId =>
  decodePrdSectionId(Array.headNonEmpty(String.split(id, "#")));

/** The id of a test a spec section asks for: the section's id, `#t` and a number. */
export const TestId = Schema.String.check(Schema.isPattern(sectionPattern("spec", "#t[1-9]\\d*")));
export type TestId = typeof TestId.Type;

/** A task id such as `t1`: no whitespace, so it survives a commit trailer. */
export const TaskId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)).pipe(
  Schema.brand("TaskId"),
);
export type TaskId = typeof TaskId.Type;
