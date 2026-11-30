import { Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";

class OperationFileError extends Schema.TaggedError<OperationFileError>()("OperationFileError", {
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
  operationError() {
    return {
      code: "file-error",
      hint: "Check the repository files and permissions, then retry.",
      field: null,
    };
  }
}

export const fileFailure = (error: PlatformError) =>
  new OperationFileError({ detail: error.message });
