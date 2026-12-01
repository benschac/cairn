/**
 * What a JavaScript runner needs to read and write a prddd workspace without Effect: find the shared
 * `.cairn/` directory, decode its files, append events and format commit trailers. Every function
 * throws a `PrdddContractError` when its input does not match the contract.
 */
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { String } from "effect";

import { PrdddContractError, encodeEventLine } from "./js-values.ts";

export {
  /**
   * Thrown by every function here when its input does not match the contract. `path` names the
   * refused field, empty when the whole input is refused, and `message` says why.
   *
   * @category errors
   */
  PrdddContractError,
  /**
   * Renders the PRD statements a task must satisfy, taken from its trace. `order: "review"` puts
   * the statements a person has to check first; `"document"` keeps the PRD's order.
   *
   * @category rendering
   */
  formatStatements,
  /**
   * The `Cairn-Task`, `Cairn-Section` and `Cairn-Session` trailer lines for a commit, one per line.
   * Landing reads these to tell which task and spec sections a commit builds.
   *
   * @category commits
   */
  formatTrailers,
  /**
   * Checks a manifest's `version` and returns the input unchanged: version 1 is the only version.
   *
   * @category parsing
   */
  migrateManifest,
  /**
   * Decodes `.cairn/config.json`, filling in a default for every setting it leaves out.
   *
   * **Example** (Reading the defaults)
   *
   * ```ts
   * import { parseConfig } from "@prddd/contract/js"
   * import * as assert from "node:assert"
   *
   * const config = parseConfig({ version: 1 })
   * assert.strictEqual(config.attempts.maxAttempts, 3)
   * ```
   *
   * @category parsing
   */
  parseConfig,
  /**
   * Decodes one line of `events.jsonl`. A line written without `v` or `actor` gets `1` and
   * `"orchestrator"`.
   *
   * **Example** (Decoding a status line)
   *
   * ```ts
   * import { parseEvent } from "@prddd/contract/js"
   * import * as assert from "node:assert"
   *
   * const event = parseEvent('{"taskId":"t12","status":"running","ts":"2026-01-01T00:00:00Z"}')
   * assert.strictEqual(event.taskId, "t12")
   * assert.strictEqual(event.v, 1)
   * ```
   *
   * @category parsing
   */
  parseEvent,
  /**
   * Decodes `.cairn/manifest.json`: every task with its branch, parent, dependencies, spec sections
   * and gate.
   *
   * **Example** (Refusing a manifest with no tasks)
   *
   * ```ts
   * import { parseManifest, PrdddContractError } from "@prddd/contract/js"
   * import * as assert from "node:assert"
   *
   * assert.throws(() => parseManifest({ version: 1, tasks: [] }), PrdddContractError)
   * ```
   *
   * @category parsing
   */
  parseManifest,
  /**
   * The same trailers as `formatTrailers`, as `--trailer` arguments to pass to `git commit`.
   *
   * @category commits
   */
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
 *
 * **Example** (Recording that a task started)
 *
 * ```ts
 * import { appendEvent, parseEvent } from "@prddd/contract/js"
 * import * as assert from "node:assert"
 * import { mkdtempSync, readFileSync } from "node:fs"
 * import { tmpdir } from "node:os"
 * import { join } from "node:path"
 *
 * // A runner writes to join(cairnDir(process.cwd()), "events.jsonl").
 * const events = join(mkdtempSync(join(tmpdir(), "prddd-")), "events.jsonl")
 * appendEvent(events, {
 *   taskId: "t12",
 *   status: "running",
 *   ts: "2026-01-01T00:00:00Z",
 *   model: "sonnet",
 *   modelId: "claude-sonnet-5-5"
 * })
 * assert.strictEqual(parseEvent(readFileSync(events, "utf8").trim()).taskId, "t12")
 * ```
 *
 * @category workspace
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
 *
 * **Example** (Finding the manifest from any worktree)
 *
 * ```ts
 * import { cairnDir } from "@prddd/contract/js"
 * import * as assert from "node:assert"
 * import { join } from "node:path"
 *
 * const manifest = join(cairnDir(process.cwd()), "manifest.json")
 * assert.ok(manifest.endsWith(".cairn/manifest.json"))
 * ```
 *
 * @category workspace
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
