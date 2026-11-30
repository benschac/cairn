import { Sha256Hex, WellFormedText } from "@prddd/contract";
import { InvalidInput, type RevisionKind } from "@prddd/contract/hosted";
import { assignSectionIds } from "@prddd/core/section-ids";
import { Effect, Result, Schema } from "effect";
import { Hex } from "effect/encoding";

const cap = 5 * 1024 * 1024;
const encoder = new TextEncoder();
const invalid = (message: string) => Result.fail(new InvalidInput({ field: "markdown", message }));

/** The import and save paths persist the same section IDs and enforce the same UTF-8 size limit. */
export const prepareMarkdown = (source: string, kind: RevisionKind) => {
  if (!Schema.is(WellFormedText)(source) || encoder.encode(source).byteLength > cap)
    return invalid("Markdown must be well-formed UTF-8 and at most 5 MiB.");
  const { markdown } = assignSectionIds(source, kind);
  const bytes = encoder.encode(markdown);
  return bytes.byteLength > cap
    ? invalid("Markdown with section IDs exceeds 5 MiB.")
    : Result.succeed({ markdown, bytes });
};

export const markdownHash = (bytes: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer)).pipe(
    Effect.map((digest) => Sha256Hex.make(Hex.encode(new Uint8Array(digest)))),
  );
