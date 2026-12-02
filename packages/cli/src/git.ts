import { Manifest, Sha } from "@prddd/contract";
import { GitCommit } from "@prddd/core/derive";
import type { FilePatch, Hunk, Patch } from "@prddd/core/schedule";
import {
  Array,
  Context,
  Effect,
  Equal,
  HashMap,
  HashSet,
  Layer,
  Option,
  Order,
  Number,
  Predicate,
  Record,
  Result,
  Schema,
  String,
  Struct,
  SynchronizedRef,
  pipe,
} from "effect";

/** Git refused a command, could not be started, or printed what prddd cannot read. */
export class GitError extends Schema.TaggedError<GitError, { readonly brand: unique symbol }>()(
  "GitError",
  {
    args: Schema.Array(Schema.String),
    detail: Schema.String,
    /** `null` when git never ran, or ran fine and printed what does not decode. */
    exitCode: Schema.NullOr(Schema.Int),
  },
) {
  operationError() {
    return { code: "git-error", hint: "Check the repository and retry.", field: null };
  }
  override get message() {
    return `git ${Array.join(this.args, " ")}: ${this.detail}`;
  }
}

/** What a commit says about itself: the fields of a `GitCommit` that do not depend on where it was read. */
export type Authored = Pick<GitCommit, "files" | "sections" | "session" | "subject" | "taskId">;

/** A commit as one `git log` prints it, before `Git.log` knows its branch and whether the base reaches it. */
export type Logged = Omit<GitCommit, "branch" | "onBase">;

/** A commit as `Git.history` reads it: the files it changed, and nothing of what it says. */
export type Changed = Pick<GitCommit, "files" | "sha">;

/** A range `Git.log` reads: a task branch from its parent task's branch, or from `baseBranch`. */
interface Range {
  readonly branch: string;
  readonly from: string;
}

/**
 * Each task branch that exists, read from its parent task's branch, or from `baseBranch` when it has
 * no parent or its parent's branch is gone (a landed parent that Graphite deleted).
 */
export const rangesOf = (
  manifest: Manifest,
  exists: (branch: string) => boolean,
): ReadonlyArray<Range> => {
  const byId = Record.fromIterableBy(manifest.tasks, (task) => task.id);
  return Array.map(
    Array.filter(manifest.tasks, ({ branch }) => exists(branch)),
    (task) => ({
      branch: task.branch,
      from: pipe(
        Option.fromNullOr(task.parent),
        Option.flatMap((parent) => Record.get(byId, parent)),
        Option.map(({ branch }) => branch),
        Option.filter(exists),
        Option.getOrElse(() => manifest.baseBranch),
      ),
    }),
  );
};

/** Every sha the manifest records for a task: what a snapshot or a person wrote in `commits`. */
export const recordedOf = (manifest: Manifest): HashSet.HashSet<Sha> =>
  HashSet.fromIterable(Array.flatMap(manifest.tasks, ({ commits }) => commits));

/**
 * One entry per sha. A commit read from a task branch keeps the first branch it was read from; a
 * commit only `baseBranch` shows (a squash merge, or a branch merged and deleted) is listed only when
 * it carries a `Cairn-Task` trailer or is one of `recorded`, with no branch. The commits come newest first, in the order of
 * `newestFirst`: one walk over `baseBranch` and every task branch that lists a commit before its
 * parents, and commits that do not reach each other by commit time. A task's commits can sit on
 * several branches, so the order each range was read in is not enough.
 */
export const assemble = (
  onBase: HashSet.HashSet<Sha>,
  fromBranches: ReadonlyArray<{
    readonly branch: string;
    readonly commits: ReadonlyArray<Logged>;
  }>,
  fromBase: ReadonlyArray<Logged>,
  newestFirst: ReadonlyArray<Sha>,
  recorded: HashSet.HashSet<Sha>,
): ReadonlyArray<GitCommit> => {
  const commits: ReadonlyArray<GitCommit> = Array.dedupeWith(
    Array.appendAll(
      Array.flatMap(fromBranches, ({ branch, commits: read }) =>
        Array.map(read, (commit) =>
          Struct.assign(commit, { branch, onBase: HashSet.has(onBase, commit.sha) }),
        ),
      ),
      Array.map(
        Array.filter(
          fromBase,
          ({ sha, taskId }) => Predicate.isNotNull(taskId) || HashSet.has(recorded, sha),
        ),
        (commit) => Struct.assign(commit, { branch: null, onBase: true }),
      ),
    ),
    (a, b) => a.sha === b.sha,
  );
  const listed = HashSet.fromIterable(Array.map(commits, ({ sha }) => sha));
  const place = HashMap.fromIterable(
    Array.map(
      Array.filter(newestFirst, (sha) => HashSet.has(listed, sha)),
      (sha, n) => [sha, n] as const,
    ),
  );
  // A commit the walk does not hold was made after it, on a branch that moved meanwhile: it is the
  // newest.
  return Array.sortWith(
    commits,
    ({ sha }) => Option.getOrElse(HashMap.get(place, sha), () => -1),
    Order.Number,
  );
};

/**
 * Git as derivation reads it (see `spec.status.cairn-status-and-cairn-approve`). `log` reads every
 * task branch of a manifest that exists, from its parent's branch, and the commits on `baseBranch`
 * that carry a `Cairn-Task` trailer or that the manifest records for a task, and says which of them
 * `baseBranch` reaches. The live layer,
 * which runs git, is `layer` in `git-live.ts`, so the in-memory layer imports no process module.
 */
export class Git extends Context.Service<
  Git,
  {
    /** Newest first: a commit comes before its parents, whichever branch each was read from. */
    readonly log: (manifest: Manifest) => Effect.Effect<ReadonlyArray<GitCommit>, GitError>;
    /**
     * The files of the last `n` commits `baseBranch` reaches, newest first, for the conflict scores
     * (see `spec.planning.conflict-scores`). A merge commit has no files.
     */
    readonly history: (
      baseBranch: string,
      n: number,
    ) => Effect.Effect<ReadonlyArray<Changed>, GitError>;
    /** `git config user.name`: none when it is unset or empty. */
    readonly userName: Effect.Effect<Option.Option<string>, GitError>;
    /**
     * The content of `path`, relative to the repository's directory, at `revision`, a branch or
     * a sha (see `spec.planning.again.cosmetic-edits`). A path the revision does not have is a
     * `GitError`.
     */
    readonly fileAt: (path: string, revision: string) => Effect.Effect<string, GitError>;
    /** The last `limit` commits `HEAD` reaches that changed `path`, newest first. */
    readonly revisionsOf: (
      path: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<Sha>, GitError>;
    /**
     * The files a running task's `branch` changes since it left `base` (see
     * `spec.orchestrator-adapter.conflict-aware-running`): the files of its commits, and the
     * uncommitted changes and new files of the worktree that has it checked out, read against the
     * merge base of `base` and `branch`.
     */
    readonly changedFiles: (
      branch: string,
      base: string,
    ) => Effect.Effect<ReadonlyArray<string>, GitError>;
    /** The same diff as `changedFiles`, as hunks in lines of the merge base's version of each file. */
    readonly patch: (branch: string, base: string) => Effect.Effect<Patch, GitError>;
  }
>()("@prddd/cli/Git") {
  /**
   * An in-memory repository with one empty commit on `baseBranch`. It provides `Git` and
   * `GitHistory`, which writes to the same repository, so a test builds a history and reads it back
   * as the live layer reads the same history from git. `userName` is what `git config user.name`
   * answers; it defaults to unset. `HEAD` is `baseBranch`, and a file's content is the sha of
   * the commit that last wrote it. A file is one line long, so a branch's `patch` changes line 1 of
   * each file it changes, and it has no worktree with uncommitted changes.
   */
  static readonly memory = (baseBranch = "main", userName: Option.Option<string> = Option.none()) =>
    Layer.effectContext(
      Effect.gen(function* () {
        const ref = yield* SynchronizedRef.make(initial(baseBranch));
        const change = <A>(f: (repo: Repo) => Effect.Effect<readonly [A, Repo], GitError>) =>
          SynchronizedRef.modifyEffect(ref, f);
        const history = GitHistory.of({
          branch: (name, from) =>
            change((repo) =>
              HashMap.has(repo.heads, name)
                ? Effect.fail(
                    refused(["branch", name, from], `a branch named '${name}' already exists`),
                  )
                : Effect.map(headOf(repo, from), (sha) => [
                    undefined,
                    Struct.evolve(repo, { heads: HashMap.set(name, sha) }),
                  ]),
            ),
          commit: (branch, authored) =>
            change((repo) =>
              Effect.map(headOf(repo, branch), (head) =>
                commitTo(repo, branch, {
                  authored: Struct.evolve(authored, { files: sortedPaths }),
                  parents: [head],
                  tree: (sha) =>
                    Array.reduce(authored.files, nodeOf(repo, head).tree, (tree, path) =>
                      HashMap.set(tree, path, sha),
                    ),
                }),
              ),
            ),
          merge: (branch, into) =>
            change((repo) =>
              Effect.map(both(repo, into, branch), ([ours, theirs]) =>
                Option.match(fastForward(repo, ours, theirs), {
                  onNone: () =>
                    commitTo(repo, into, {
                      authored: {
                        files: [],
                        sections: [],
                        session: null,
                        subject: mergeSubject(branch),
                        taskId: null,
                      },
                      parents: [ours, theirs],
                      tree: () => merged(repo, ours, theirs),
                    }),
                  onSome: (head) => [head, Struct.evolve(repo, { heads: HashMap.set(into, head) })],
                }),
              ),
            ),
          squash: (branch, into, authored) =>
            change((repo) =>
              Effect.map(both(repo, into, branch), ([ours, theirs]) => {
                const before = nodeOf(repo, ours).tree;
                const after = Option.match(fastForward(repo, ours, theirs), {
                  onNone: () => merged(repo, ours, theirs),
                  onSome: (head) => nodeOf(repo, head).tree,
                });
                const changed = Array.filter(
                  Array.fromIterable(HashMap.keys(after)),
                  (path) => !Equal.equals(HashMap.get(before, path), HashMap.get(after, path)),
                );
                return commitTo(repo, into, {
                  authored: Struct.assign(authored, { files: sortedPaths(changed) }),
                  parents: [ours],
                  tree: () => after,
                });
              }),
            ),
        });
        const changedOf = Effect.fnUntraced(function* (branch: string, base: string) {
          const repo = yield* SynchronizedRef.get(ref);
          const [ours, theirs] = yield* both(repo, base, branch);
          const before = Option.match(mergeBaseOf(repo, ours, theirs), {
            onNone: () => HashMap.empty<string, string>(),
            onSome: ({ tree }) => tree,
          });
          const after = nodeOf(repo, theirs).tree;
          return sortedPaths(
            Array.filter(
              Array.appendAll(
                Array.fromIterable(HashMap.keys(before)),
                Array.fromIterable(HashMap.keys(after)),
              ),
              (path) => !Equal.equals(HashMap.get(before, path), HashMap.get(after, path)),
            ),
          );
        });
        const git = Git.of({
          changedFiles: changedOf,
          patch: (branch, base) =>
            Effect.map(changedOf(branch, base), (files) =>
              Array.map(files, (file): FilePatch => ({
                added: 1,
                file,
                hunks: [{ count: 1, start: 1 }],
                removed: 1,
              })),
            ),
          fileAt: Effect.fnUntraced(function* (path: string, revision: string) {
            const repo = yield* SynchronizedRef.get(ref);
            const sha = yield* revisionOf(repo, revision);
            return yield* Effect.fromOption(HashMap.get(nodeOf(repo, sha).tree, path), () =>
              refused(
                ["show", `${revision}:${path}`],
                `path '${path}' does not exist in '${revision}'`,
              ),
            );
          }),
          revisionsOf: Effect.fnUntraced(function* (path: string, limit: number) {
            const repo = yield* SynchronizedRef.get(ref);
            const head = yield* headOf(repo, baseBranch);
            return pipe(
              newestAncestors(repo, head),
              Array.filter((sha) => Array.contains(nodeOf(repo, sha).files, path)),
              Array.take(limit),
            );
          }),
          userName: Effect.succeed(userName),
          history: Effect.fnUntraced(function* (base: string, n: number) {
            const repo = yield* SynchronizedRef.get(ref);
            const head = yield* headOf(repo, base);
            return pipe(
              newestAncestors(repo, head),
              Array.map((sha): Changed => ({ files: nodeOf(repo, sha).files, sha })),
              Array.take(n),
            );
          }),
          log: (manifest) =>
            Effect.flatMap(SynchronizedRef.get(ref), (repo) => {
              const reach = (name: string) =>
                Option.match(HashMap.get(repo.heads, name), {
                  onNone: () => HashSet.empty<Sha>(),
                  onSome: (head) => ancestorsOf(repo, head),
                });
              // Newest first, as git log prints them.
              const listed = (shas: HashSet.HashSet<Sha>): ReadonlyArray<Logged> =>
                Array.map(Array.sort(Array.fromIterable(shas), Order.flip(Order.String)), (sha) =>
                  Struct.omit(nodeOf(repo, sha), ["tree"]),
                );
              const onBase = reach(manifest.baseBranch);
              return Effect.as(
                headOf(repo, manifest.baseBranch),
                assemble(
                  onBase,
                  Array.map(
                    rangesOf(manifest, (branch) => HashMap.has(repo.heads, branch)),
                    ({ branch, from }) => ({
                      branch,
                      commits: listed(HashSet.difference(reach(branch), reach(from))),
                    }),
                  ),
                  listed(onBase),
                  // Synthetic shas increase in commit order, so descending order lists a commit before its parents.
                  Array.sort(
                    Array.fromIterable(HashMap.keys(repo.nodes)),
                    Order.flip(Order.String),
                  ),
                  recordedOf(manifest),
                ),
              );
            }),
        });
        return Context.make(Git, git).pipe(Context.add(GitHistory, history));
      }),
    );
}

/**
 * Writes history the way an orchestrator and a merge do. `Git.memory` provides it over its in-memory
 * repository; the live layer's test provides one that runs git. A merge fast-forwards when it can
 * and otherwise makes a merge commit with `mergeSubject`; a merge and a squash both resolve a
 * conflict in favour of the branch merged in (`-X theirs`). A merge commit has no files, as
 * `git log --name-only` shows it.
 */
export class GitHistory extends Context.Service<
  GitHistory,
  {
    /** Creates `name` at the head of `from`. */
    readonly branch: (name: string, from: string) => Effect.Effect<void, GitError>;
    /** A commit on `branch` that writes new content to each of its files. */
    readonly commit: (branch: string, authored: Authored) => Effect.Effect<Sha, GitError>;
    /** Merges `branch` into `into` and returns the new head of `into`. */
    readonly merge: (branch: string, into: string) => Effect.Effect<Sha, GitError>;
    /** One commit on `into` with what merging `branch` would change, and the trailers given. */
    readonly squash: (
      branch: string,
      into: string,
      authored: Omit<Authored, "files">,
    ) => Effect.Effect<Sha, GitError>;
  }
>()("@prddd/cli/GitHistory") {}

/** The subject of the merge commit `GitHistory.merge` makes. */
export const mergeSubject = (branch: string) => `Merge branch '${branch}'`;

const refused = (args: ReadonlyArray<string>, detail: string) =>
  new GitError({ args, detail, exitCode: 128 });

/** A commit in the in-memory repository: what it says, and the content of every file it has. */
interface Node extends Logged {
  /** Each path's content, named by the commit that last wrote it. */
  readonly tree: HashMap.HashMap<string, string>;
}

interface Repo {
  readonly heads: HashMap.HashMap<string, Sha>;
  readonly nodes: HashMap.HashMap<Sha, Node>;
}

/** The `n`th commit's sha, so shas sort in the order commits were made. */
const shaOf = (n: number): Sha => Sha.make(String.padStart(40, "0")(n.toString(16)));

const ROOT = shaOf(0);

const initial = (baseBranch: string): Repo => ({
  heads: HashMap.make([baseBranch, ROOT]),
  nodes: HashMap.make([
    ROOT,
    {
      files: [],
      parents: [],
      sections: [],
      session: null,
      sha: ROOT,
      subject: "Initial commit",
      taskId: null,
      tree: HashMap.empty(),
    },
  ]),
});

const sortedPaths = (paths: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.sort(Array.dedupe(paths), Order.String);

/** The heads of `into` and `branch`, for a merge of `branch` into `into`. */
const both = (repo: Repo, into: string, branch: string) =>
  Effect.all([headOf(repo, into), headOf(repo, branch)]);

const headOf = (repo: Repo, branch: string) =>
  Effect.fromOption(HashMap.get(repo.heads, branch)).pipe(
    Effect.mapError(() => refused(["rev-parse", branch], `unknown revision '${branch}'`)),
  );

/** A branch's head, or a sha the repository has. */
const revisionOf = (repo: Repo, revision: string) =>
  Option.match(
    Option.filter(Schema.decodeOption(Sha)(revision), (sha) => HashMap.has(repo.nodes, sha)),
    { onNone: () => headOf(repo, revision), onSome: Effect.succeed },
  );

/** A head or a parent always has its node; a missing one is a bug in this module, so it throws. */
const nodeOf = (repo: Repo, sha: Sha): Node =>
  Option.getOrThrowWith(
    HashMap.get(repo.nodes, sha),
    () => new globalThis.Error(`no commit ${sha}`),
  );

/** `sha` and every commit it reaches. */
const ancestorsOf = (repo: Repo, sha: Sha): HashSet.HashSet<Sha> => {
  const walk = (seen: HashSet.HashSet<Sha>, next: Sha): HashSet.HashSet<Sha> =>
    HashSet.has(seen, next)
      ? seen
      : Array.reduce(nodeOf(repo, next).parents, HashSet.add(seen, next), walk);
  return walk(HashSet.empty(), sha);
};

// Synthetic SHAs increase in commit order, so descending order matches git log.
const newestAncestors = (repo: Repo, head: Sha) =>
  Array.sort(Array.fromIterable(ancestorsOf(repo, head)), Order.flip(Order.String));

/** The head `ours` takes when merging `theirs` needs no merge commit: itself, or `theirs` by fast-forward. */
const fastForward = (repo: Repo, ours: Sha, theirs: Sha): Option.Option<Sha> =>
  HashSet.has(ancestorsOf(repo, ours), theirs)
    ? Option.some(ours)
    : HashSet.has(ancestorsOf(repo, theirs), ours)
      ? Option.some(theirs)
      : Option.none();

/** The common ancestor nearest both: the one that reaches the most commits. */
const mergeBaseOf = (repo: Repo, ours: Sha, theirs: Sha): Option.Option<Node> =>
  Array.match(
    Array.fromIterable(HashSet.intersection(ancestorsOf(repo, ours), ancestorsOf(repo, theirs))),
    {
      onEmpty: () => Option.none(),
      onNonEmpty: (common) =>
        Option.some(
          nodeOf(
            repo,
            Array.max(
              common,
              Order.mapInput(Order.Number, (sha: Sha) => HashSet.size(ancestorsOf(repo, sha))),
            ),
          ),
        ),
    },
  );

/** A three-way merge of trees with `-X theirs`: a path `theirs` changed takes its content. */
const merged = (repo: Repo, ours: Sha, theirs: Sha): HashMap.HashMap<string, string> => {
  const base = Option.match(mergeBaseOf(repo, ours, theirs), {
    onNone: () => HashMap.empty<string, string>(),
    onSome: ({ tree }) => tree,
  });
  return HashMap.reduce(nodeOf(repo, theirs).tree, nodeOf(repo, ours).tree, (tree, content, path) =>
    Equal.equals(HashMap.get(base, path), Option.some(content))
      ? tree
      : HashMap.set(tree, path, content),
  );
};

/** Adds a commit on top of `branch`, whose tree may name the new commit's sha. */
const commitTo = (
  repo: Repo,
  branch: string,
  next: {
    readonly authored: Authored;
    readonly parents: ReadonlyArray<Sha>;
    readonly tree: (sha: Sha) => HashMap.HashMap<string, string>;
  },
): readonly [Sha, Repo] => {
  const sha = shaOf(HashMap.size(repo.nodes));
  return [
    sha,
    {
      heads: HashMap.set(repo.heads, branch, sha),
      nodes: HashMap.set(
        repo.nodes,
        sha,
        Struct.assign(next.authored, { parents: next.parents, sha, tree: next.tree(sha) }),
      ),
    },
  ];
};

/** `@@ -40,3 +40,5 @@`: where a hunk starts in the old file and the new, and how many lines each has. */
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

const countOf = (text: string | undefined): number =>
  Option.getOrElse(
    Option.flatMap(Option.fromUndefinedOr(text), (digits) =>
      Schema.decodeOption(Schema.NumberFromString)(digits),
    ),
    () => 1,
  );

const decodeQuoted = Schema.decodeOption(Schema.fromJsonString(Schema.String));

/**
 * A path as a diff header gives it, without the tab git puts after a path with a space, git's
 * quotes and escapes, or its `a/` or `b/` prefix. Git quotes a path the way a JSON string is
 * quoted, short of its octal escapes, which only a name outside UTF-8 needs with
 * `core.quotePath=false`.
 */
const pathOf = (field: string): string => {
  const header = String.endsWith("\t")(field) ? String.slice(0, -1)(field) : field;
  const unquoted =
    String.startsWith('"')(header) && String.endsWith('"')(header)
      ? Option.getOrElse(decodeQuoted(header), () => String.slice(1, -1)(header))
      : header;
  return String.startsWith("a/")(unquoted) || String.startsWith("b/")(unquoted)
    ? String.slice(2)(unquoted)
    : unquoted;
};

/**
 * One file of `git diff -U0` output: its path from the `+++` line, or the `---` line for a
 * deleted file, or the `diff --git` line when the diff has neither (a binary or a mode change); its
 * hunks in old-file lines; and the lines they add and remove.
 */
const filePatchOf = (block: string): Option.Option<FilePatch> => {
  const lines = String.split(block, "\n");
  const header = (prefix: string) =>
    Option.map(
      Array.findFirst(lines, (line) => String.startsWith(prefix)(line)),
      (line) => String.slice(String.length(prefix))(line),
    );
  const named = (prefix: string) => Option.filter(header(prefix), (path) => path !== "/dev/null");
  const file = pipe(
    named("+++ "),
    Option.orElse(() => named("--- ")),
    Option.map(pathOf),
    Option.orElse(() =>
      Option.flatMap(Array.head(lines), (first) =>
        Option.flatMap(String.match(/ b\/(.+)$/u)(first), (found) => Array.get(found, 1)),
      ),
    ),
  );
  const hunks = Array.filterMap(lines, (line) =>
    Option.match(String.match(HUNK)(line), {
      onNone: () => Result.failVoid,
      onSome: (found) =>
        Result.succeed({
          added: countOf(found[4]),
          hunk: { count: countOf(found[2]), start: countOf(found[1]) } satisfies Hunk,
        }),
    }),
  );
  return Option.map(file, (path): FilePatch => ({
    added: Number.sumAll(Array.map(hunks, ({ added }) => added)),
    file: path,
    hunks: Array.map(hunks, ({ hunk }) => hunk),
    removed: Number.sumAll(Array.map(hunks, ({ hunk }) => hunk.count)),
  }));
};

/** The files of `git diff -U0` output, each with its hunks: what `Git.patch` returns. */
export const patchOf = (diff: string): Patch =>
  Array.getSomes(
    Array.map(Array.filter(String.split(diff, /^diff --git /mu), String.isNonEmpty), filePatchOf),
  );
