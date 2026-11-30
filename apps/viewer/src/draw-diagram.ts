import { DIAGRAM_SOURCE_LIMIT } from "@prddd/contract";
import { Array, Effect, Hash, Number, Option, Predicate, String } from "effect";
import { renderAsync } from "pele/lazy";

/**
 * Pele draws a Mermaid diagram as an SVG string. It escapes the diagram's text, ignores `click`
 * callbacks and filters styles, so the SVG holds shapes and text and nothing that runs. Links and
 * images are switched off as well: a diagram in a PRD must not navigate anywhere or fetch anything.
 * The lazy entry loads each diagram type's code on its first use, so the bundle holds the core
 * only and a PRD with no diagram costs nothing.
 */
const drawn = (source: string, width: number): Promise<string> =>
  renderAsync(source, {
    // One prefix per diagram keeps the ids inside two diagrams on a page apart.
    idPrefix: `diagram-${Hash.string(source) >>> 0}`,
    images: false,
    // The limit lint checks a block against, so a diagram lint accepted is drawn.
    limit: DIAGRAM_SOURCE_LIMIT,
    links: false,
    ...Option.match(Option.liftPredicate(width, Number.isGreaterThan(0)), {
      onNone: () => ({}),
      onSome: (maxWidth) => ({ maxWidth }),
    }),
  }).then(({ svg }) => svg);

/** The first line of an error: Pele's messages go on to quote the source. */
const reasonOf = (error: unknown): string =>
  Predicate.isError(error)
    ? String.trim(Array.headNonEmpty(String.split(error.message, "\n")))
    : "The diagram could not be drawn";

/** The SVG for a diagram in a column `width` pixels wide, or why it could not be drawn. */
export const drawDiagram = (source: string, width: number): Effect.Effect<string, string> =>
  Effect.tryPromise({ catch: reasonOf, try: () => drawn(source, width) });
