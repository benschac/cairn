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

/** A `file-error` with its own explanation, for a path the operation refuses to write. */
export const fileProblem = (detail: string) => new OperationFileError({ detail });

/** A repository entry the operation would use that is a symbolic link, a directory or another kind. */
export const notRegularFile = (relative: string) =>
  new OperationFileError({ detail: `${relative} is not a regular file` });
