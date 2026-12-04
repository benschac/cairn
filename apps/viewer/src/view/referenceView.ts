import type { Trace } from "@prddd/contract";
import type { Html } from "@effect/ui/html";
import { HashSet, Option, Schema } from "effect";

import { Message } from "../message.ts";
import { PrdReference } from "../model.ts";
import { prdReferencesOf } from "../reader.ts";

const decodePrdReference = Schema.decodeUnknownOption(PrdReference);

/**
 * What clicking a PRD ID sends: only for an ID the trace holds as a section, list item or
 * statement, so a stray or removed ID is never a button that does nothing.
 */
export const prdReferenceMessageOf = (trace: Trace) => {
  const referenceOf = prdReferenceOf(trace);
  return (id: string): Option.Option<Message> =>
    Option.map(referenceOf(id), (reference) => Message.ClickedPrdReference({ id: reference }));
};

/** The PRD ID a text names, when the trace holds it as a section, list item or statement. */
export const prdReferenceOf = (trace: Trace) => {
  const references = prdReferencesOf(trace);
  return (id: string): Option.Option<PrdReference> =>
    Option.filter(decodePrdReference(id), (reference) => HashSet.has(references, reference));
};

/** A PRD ID as a native button that scrolls the PRD pane to it and marks it. */
export const prdReferenceView = (h: Html.H<Message>, id: PrdReference) =>
  h.button
    .attr("type", "button")
    .class("ref ref-button")
    .attr("data-prd-reference", id)
    .on("click", Message.ClickedPrdReference({ id }))
    .children(id);
