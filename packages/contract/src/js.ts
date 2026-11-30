import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { String } from "effect";

import { PrdddContractError, encodeEventLine } from "./js-values.ts";

export {
  PrdddContractError,
  formatStatements,
  formatTrailers,
  migrateManifest,
  parseConfig,
  parseEvent,
  parseManifest,
  trailerArgs,
} from "./js-values.ts";

const NEWLINE = 10;

/**
 * Appends one event to `events.jsonl` as a single `O_APPEND` write of one line, so concurrent
 * writers never interleave. The event is validated first, as the encoded object a JavaScript
 * caller has to hand (`ts` a string; `v` and `actor` may be left out and are written in);
 * an invalid one throws a `PrdddContractError` and writes nothing. A file whose last line has no
 * newline gets one first, in the same write (readers skip the blank line two such writers can leave).
 * A short write throws instead of leaving a torn line behind.
 */
export const appendEvent = (path: string, event: unknown): void => {
  const line = `${encodeEventLine(event)}\n`;
  const fd = openSync(path, constants.O_APPEND | constants.O_CREAT | constants.O_RDWR);
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    const unterminated =
      size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== NEWLINE;
    const bytes = Buffer.from(unterminated ? `\n${line}` : line, "utf8");
    const written = writeSync(fd, bytes);
    if (written !== bytes.length) {
      throw new PrdddContractError({
        message: `wrote ${written} of ${bytes.length} bytes to ${path}`,
        path: "",
      });
    }
  } finally {
    closeSync(fd);
  }
};

/**
 * The main checkout's `.cairn/`, found from git's common directory the way the CLI does,
 * so a linked worktree reaches the same directory as everyone else.
 */
export const cairnDir = (cwd: string): string => {
  const commonDir = String.trim(
    execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  if (basename(commonDir) !== ".git") {
    throw new PrdddContractError({
      message: `${commonDir} is not a .git directory`,
      path: "cwd",
    });
  }
  return join(dirname(commonDir), ".cairn");
};
