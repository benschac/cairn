/**
 * What a JavaScript runner needs to read and write a prddd workspace without Effect: find the shared
 * `.cairn/` directory, decode its files, append events and format commit trailers. The parse
 * functions and `appendEvent` throw a `PrdddContractError` when their input does not match the
 * contract; `cairnDir` throws git's error outside a checkout.
 */
import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { String } from "effect";

import { PrdddContractError, encodeEventLine } from "./js-values.ts";

export {
  /**
   * Thrown when an input does not match the contract. `path` names the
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
   * Decodes `.cairn/config.json`, filling in the defaults the contract gives. A setting with no
   * default, such as `attempts.maxCostUsd`, stays absent when the file leaves it out.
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
   * Decodes one line of `events.jsonl`: a status event, a usage event, or a conflict event (a
   * `hold`, `release`, `notice` or `restack` the orchestrator wrote). A line without `v` gets
   * `1`, and a status line without `actor` gets `"orchestrator"`.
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
 * A short write throws instead of leaving a torn line behind. A conflict event is appended the
 * same way: `{ kind: "conflict", taskId, ts, action: "hold", other: "t12", first: null, files,
 * score, detail }` records a held task, which stays `pending`.
 *
 * **Example** (Recording that a task started)
 *
 * ```ts
 * import { appendEvent, parseEvent } from "@prddd/contract/js"
 * import * as assert from "node:assert"
 * import { mkdtempSync, readFileSync, rmSync } from "node:fs"
 * import { tmpdir } from "node:os"
 * import { join } from "node:path"
 *
 * // A runner writes to join(cairnDir(process.cwd()), "events.jsonl").
 * const dir = mkdtempSync(join(tmpdir(), "prddd-"))
 * try {
 *   const events = join(dir, "events.jsonl")
 *   appendEvent(events, {
 *     taskId: "t12",
 *     status: "running",
 *     ts: "2026-01-01T00:00:00Z",
 *     model: "sonnet",
 *     modelId: "claude-sonnet-5-5"
 *   })
 *   assert.strictEqual(parseEvent(readFileSync(events, "utf8").trim()).taskId, "t12")
 * } finally {
 *   rmSync(dir, { recursive: true, force: true })
 * }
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
 * import { execFileSync } from "node:child_process"
 * import { mkdtempSync, rmSync } from "node:fs"
 * import { tmpdir } from "node:os"
 * import { basename, dirname, join } from "node:path"
 *
 * const repo = mkdtempSync(join(tmpdir(), "prddd-"))
 * try {
 *   execFileSync("git", ["init", "-q"], { cwd: repo })
 *   // A runner passes process.cwd(), from the main checkout or any of its worktrees.
 *   const manifest = join(cairnDir(repo), "manifest.json")
 *   assert.strictEqual(basename(dirname(manifest)), ".cairn")
 * } finally {
 *   rmSync(repo, { recursive: true, force: true })
 * }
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
