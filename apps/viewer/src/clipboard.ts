import { PrdSectionId } from "@prddd/contract";
import { UiSchema } from "@effect/ui";
import { Option, Schema } from "effect";

export const CopyTarget = UiSchema.TaggedEnum({
  Link: { path: Schema.String },
  Section: { id: PrdSectionId },
});
type CopyTarget = typeof CopyTarget.Type;

export const Clipboard = UiSchema.TaggedEnum({
  Idle: { request: Schema.Int },
  Writing: { request: Schema.Int, target: CopyTarget },
  Copied: { request: Schema.Int, target: CopyTarget },
});
type Clipboard = typeof Clipboard.Type;

export const startCopy = (state: Clipboard, target: CopyTarget) =>
  Clipboard.Writing({ request: state.request + 1, target });

export const dismissCopy = (state: Clipboard) => Clipboard.Idle({ request: state.request });

const sameTarget = Schema.toEquivalence(CopyTarget);

export const finishCopy = (
  state: Clipboard,
  request: number,
  target: CopyTarget,
  succeeded: boolean,
): Clipboard =>
  Clipboard.guards.Writing(state) && state.request === request && sameTarget(state.target, target)
    ? succeeded
      ? Clipboard.Copied({ request, target: state.target })
      : dismissCopy(state)
    : state;

export const copiedLinkOf = (state: Clipboard): Option.Option<string> =>
  Clipboard.guards.Copied(state) && CopyTarget.guards.Link(state.target)
    ? Option.some(state.target.path)
    : Option.none();

export const copiedSectionOf = (state: Clipboard): Option.Option<PrdSectionId> =>
  Clipboard.guards.Copied(state) && CopyTarget.guards.Section(state.target)
    ? Option.some(state.target.id)
    : Option.none();
