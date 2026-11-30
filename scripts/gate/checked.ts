import { Array, pipe, String } from "effect";

// The file in git's common directory, shared by every worktree, that lists checked commits one per line.
export const RECORD_FILE = "cairn-checked";
// How many of the latest checked commits the record keeps.
export const RECORD_LIMIT = 200;

const linesOf = (text: string) =>
  Array.filter(Array.map(String.split(text, "\n"), String.trim), String.isNonEmpty);

// The record with `sha` added as the latest checked commit, keeping at most RECORD_LIMIT commits.
export const appendRecord = (record: string, sha: string): string =>
  pipe(
    linesOf(record),
    Array.filter((line) => line !== sha),
    Array.append(sha),
    Array.takeRight(RECORD_LIMIT),
    Array.join("\n"),
    String.concat("\n"),
  );

// The checked commits in a record, latest first.
export const recordedCommits = (record: string): Array<string> => Array.reverse(linesOf(record));
