import { Option, Schema, Runtime } from "effect";
import { LinkError, type Operational } from "@prddd/contract";
import { LinkArgError } from "../link-args.ts";
import { NoteNotFound, SessionNotFound } from "../trace-store.ts";
import { MissingFile, UnreadableFile, MalformedFile } from "../workspace.ts";

export class ToolFailure extends Schema.TaggedError<ToolFailure>()("ToolFailure", {
  code: Schema.String,
  detail: Schema.String,
  hint: Schema.String,
  /** The input field at fault, when there is one. */
  field: Schema.optionalKey(Schema.String),
}) {
  override get message() {
    return this.detail;
  }
  operationError() {
    return {
      code: this.code,
      hint: this.hint,
      field: Option.getOrNull(Option.fromUndefinedOr(this.field)),
    };
  }
}
export const toolFailure =
  (code: string, hint: string) =>
  (error: unknown): Operational => {
    if (Schema.is(MalformedFile)(error))
      return new MalformedFile({
        file: error.file,
        path: error.path,
        line: error.line,
        detail: "The stored value does not match its schema.",
      });
    if (Schema.is(UnreadableFile)(error))
      return new UnreadableFile({ file: error.file, reason: "Read access failed." });
    return Schema.is(ToolFailure)(error) ||
      Schema.is(JudgeFlagged)(error) ||
      Schema.is(MissingFile)(error)
      ? error
      : new ToolFailure({
          code,
          detail:
            Schema.is(LinkError)(error) ||
            Schema.is(LinkArgError)(error) ||
            Schema.is(NoteNotFound)(error) ||
            Schema.is(SessionNotFound)(error)
              ? error.message
              : "The operation could not finish.",
          hint,
        });
  };

/** `prd judge --strict` found a `flag`. */
export class JudgeFlagged extends Schema.TaggedError<
  JudgeFlagged,
  { readonly brand: unique symbol }
>()("JudgeFlagged", { flags: Schema.Int }) {
  override readonly [Runtime.errorReported] = false;
  operationError() {
    return {
      code: "judge-flagged",
      hint: "Review the flagged judgments in .cairn/judgments.json.",
      field: null,
    };
  }
  override get message() {
    return `prd judge found ${this.flags} ${this.flags === 1 ? "flag" : "flags"}`;
  }
}
