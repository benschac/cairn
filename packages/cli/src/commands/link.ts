import type { Manifest, Sha } from "@prddd/contract";
import { commitsByTaskOf } from "@prddd/core/derive";
import type { GitCommit } from "@prddd/core/derive";
import { sectionIdsOf } from "@prddd/core/section-ids";
import { Array, Console, Context, Effect, Option, Record, Stdio, Struct, pipe } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { argumentsFor, gitOfCheckout, linkError, linkOperation } from "../operations/link.ts";
import { errorOf, notInitialized, runOperation } from "../operations/run.ts";
import { checkedEntry } from "../operations/paths.ts";
import { MainCheckout } from "../main-checkout.ts";
import { reportOperationError } from "../operations/cli.ts";
import { Git } from "../git.ts";
import { pathOfArgs } from "../link-args.ts";
import type { LinkPlan } from "../link-args.ts";
import { CAIRN_DIRECTORY, loadBackfill, loadManifest, loadPrd, loadSpec } from "../workspace.ts";

/** The port `prd serve` uses. */
export const DEFAULT_BASE = "http://localhost:4310";

/** What `prd link` and `prd note add` check their arguments against, read from the repository. */
const readPlan = Effect.gen(function* () {
  const git = yield* Git;
  const [prd, spec, manifest, backfill] = yield* Effect.all([
    loadPrd,
    loadSpec,
    loadManifest,
    loadBackfill,
  ]);
  const commits = yield* git.log(manifest, backfill);
  // The same commits the trace gives each task, newest first as `Git.log` lists them.
  const byTask = commitsByTaskOf(backfill, commits);
  return {
    commits: Record.fromIterableWith(commits, ({ sha, taskId }) => [sha, taskId] as const),
    sections: Array.appendAll(sectionIdsOf(prd), sectionIdsOf(spec)),
    tasks: Record.fromIterableWith(manifest.tasks, (task: Manifest["tasks"][number]) => [
      task.id,
      {
        commits: Array.map(
          Option.getOrElse(Record.get(byTask, task.id), (): ReadonlyArray<GitCommit> => []),
          ({ sha }): Sha => sha,
        ),
        parent: task.parent,
      },
    ]),
  } satisfies LinkPlan;
});

class LinkSnapshot extends Context.Service<LinkSnapshot, LinkPlan>()("cli/LinkSnapshot") {}
export const planOf = Effect.serviceOption(LinkSnapshot).pipe(
  Effect.flatMap(Option.match({ onNone: () => readPlan, onSome: Effect.succeed })),
);
/**
 * Fails as the operation would in a checkout without `.cairn/`, before the plan's files are read.
 * Any other problem with the entry is left for the read or the operation to report.
 */
const initialized = Effect.gen(function* () {
  const root = yield* (yield* MainCheckout).root.pipe(
    Effect.mapError((error) => errorOf(error, [])),
  );
  yield* checkedEntry(root, CAIRN_DIRECTORY, "Directory").pipe(
    Effect.catchDefect(() => Effect.succeed(true)),
    Effect.orElseSucceed(() => true),
    Effect.filterOrFail((present) => present, notInitialized),
  );
});

/** Keep the head used to interpret CLI arguments through the entire operation. */
export const withLinkSnapshot = <A, E, R>(action: Effect.Effect<A, E, R>) =>
  Effect.flatMap(
    initialized.pipe(
      Effect.andThen(readPlan.pipe(Effect.mapError((error) => errorOf(linkError(error), [])))),
    ),
    (snapshot) => Effect.provideService(action, LinkSnapshot, snapshot),
  );
/** The arguments after the `link` subcommand, in the order they were typed. */
const tokensAfterLink = Effect.map(
  Effect.flatMap(Stdio.Stdio, ({ args }) => args),
  (args) =>
    pipe(
      Array.findFirstIndex(args, (arg) => arg === "link"),
      Option.match({ onNone: () => [], onSome: (at) => Array.drop(args, at + 1) }),
    ),
);

/**
 * `prd link`: prints the link the `tokens` name, after `base` (the path alone for an empty
 * `base`). It reads files and git and never writes. A token it refuses fails the command, which
 * exits 1.
 */
export const link = Effect.fn("link")(function* (options: {
  readonly base: string;
  readonly tokens: ReadonlyArray<string>;
}) {
  const plan = yield* planOf;
  const path = yield* Effect.fromResult(pathOfArgs(options.tokens, plan));
  yield* Console.log(`${options.base}${path}`);
});

/** The link arguments `prd link` and `prd note add` take, declared so `effect/cli` accepts them; each command reads them in order from the argv. */
export const linkArguments = {
  commit: Flag.String("commit").pipe(
    Flag.withDescription("A commit, by its full sha"),
    Flag.atLeast(0),
  ),
  file: Flag.String("file").pipe(
    Flag.withDescription("A file in the diff or commit before it"),
    Flag.atLeast(0),
  ),
  line: Flag.String("line").pipe(
    Flag.withDescription("A line, 40, or a range, 40-42, in the file before it"),
    Flag.atLeast(0),
  ),
  note: Flag.String("note").pipe(Flag.withDescription("A note, by its id"), Flag.atLeast(0)),
  old: Flag.Boolean("old").pipe(
    Flag.withDescription("Put the --line that follows on the old side of the diff"),
    Flag.withDefault(false),
  ),
  passage: Flag.String("passage").pipe(
    Flag.withDescription("Text quoted from the section right before it"),
    Flag.atLeast(0),
  ),
  refs: Argument.String("ref").pipe(
    Argument.withDescription("A section ID or a task ID, in the order to link them"),
    Argument.variadic(),
  ),
  segment: Flag.String("segment").pipe(
    Flag.withDescription("The finished trunk of the stack a root task starts"),
    Flag.atLeast(0),
  ),
  stack: Flag.String("stack").pipe(
    Flag.withDescription("The stack a root task starts"),
    Flag.atLeast(0),
  ),
  turn: Flag.String("turn").pipe(
    Flag.withDescription("A turn of an agent session, as <session>/<turn>"),
    Flag.atLeast(0),
  ),
};

export const linkCommand = Command.make(
  "link",
  Struct.assign(linkArguments, {
    base: Flag.String("base").pipe(
      Flag.withDescription(
        `The viewer origin (default ${DEFAULT_BASE}). An empty value prints the path alone.`,
      ),
      Flag.withDefault(DEFAULT_BASE),
    ),
  }),

  ({ base }) =>
    Effect.gen(function* () {
      const tokens = yield* tokensAfterLink;
      const steps = yield* argumentsFor(tokens).pipe(
        Effect.mapError((error) => errorOf(error, [])),
      );
      const { url } = yield* runOperation(linkOperation, { base, steps });
      yield* Console.log(url);
    }).pipe(
      withLinkSnapshot,
      Effect.provide(gitOfCheckout),
      Effect.catchTag("NotARepository", (error) => Effect.fail(errorOf(error, []))),
      reportOperationError,
    ),
).pipe(
  Command.withDescription("Print a link into the viewer to a section, task, commit, file or line"),
);
