import { Array, Schema, String } from "effect";
import { WorkspaceId, DocumentId, RevisionId } from "./hosted/ids.ts";
import { Sha256Hex } from "./judgments.ts";

export const HostedOrigin = Schema.NonEmptyString.check(
  Schema.makeFilter((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      value === url.origin &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          Array.contains(["localhost", "127.0.0.1", "[::1]"], url.hostname)))
    );
  }),
);
const RevisionMark = Schema.Struct({ revision: RevisionId, hash: Sha256Hex });
/** Local pointers only. Credentials belong to the machine, outside the repository. */
export const Connection = Schema.Struct({
  version: Schema.Literal(1),
  origin: HostedOrigin,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  prd: RevisionMark,
  spec: Schema.NullOr(RevisionMark),
  approvalsSeen: Schema.Array(Schema.String),
});
export type Connection = typeof Connection.Type;
export const ConnectionJson = Schema.fromJsonString(Connection, { space: 2 });

/**
 * Only repository locations suitable for sharing. Local filesystem paths never leave the machine: as
 * in git, a single letter before the colon is a Windows drive, not an scp-style host, unless a user
 * part such as `git@` comes first.
 */
export const safeRemote = (raw: string): string | null => {
  const scp = /^(?:git@|(?![a-zA-Z]:))([a-zA-Z0-9.-]+):([a-zA-Z0-9_./-]+)$/u.exec(raw);
  if (scp !== null && !String.includes("://")(raw)) return "ssh://" + scp[1] + "/" + scp[2];
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (
    (url.protocol !== "https:" && url.protocol !== "ssh:" && url.protocol !== "git:") ||
    url.hostname === ""
  )
    return null;
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
};
