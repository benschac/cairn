import { Schema } from "effect";

export const DraftPromptEvents = {
  answer: Schema.Struct({ text: Schema.String }),
  closed: Schema.Struct({}),
};

export const ManifestReviewEvents = {
  accepted: Schema.Struct({}),
  declined: Schema.Struct({}),
  undoRequested: Schema.Struct({ number: Schema.Number }),
  undoFinished: Schema.Struct({}),
};
