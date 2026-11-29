import { Array, HashMap, HashSet, Option, Predicate, Result, String } from "effect";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

export interface Declaration {
  readonly name: string;
  readonly uses: ReadonlyArray<string>;
}

interface HotspotTask {
  readonly id: string;
  readonly bodies: ReadonlyArray<string>;
}

const FUNNEL = 0.75;
// Consume complete path-like tokens before testing their shape, so a long identifier is scanned once.
const TOKEN = /[$\u200c\u200d\p{ID_Continue}.@~[\]\\/-]+\(?/gu;
// A subscript on the left operand distinguishes division from a directory separator.
const INDEXED_DIVISION = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}.]*(?:\[[^\]\\/]+\])+\//u;
const EXTENSION = /\.(?:[cm]?[jt]sx?|json|md|css|html)$/iu;
const IDENTIFIER =
  /(?<![$\u200c\u200d\p{ID_Continue}])[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;

const wordsIn = (node: Nodes): ReadonlyArray<string> =>
  node.type === "inlineCode"
    ? Array.flatMap(Array.fromIterable(String.matchAll(TOKEN)(node.value)), ([token]) =>
        (/[\\/]/u.test(token) && !INDEXED_DIVISION.test(token)) || EXTENSION.test(token)
          ? []
          : Array.map(Array.fromIterable(String.matchAll(IDENTIFIER)(token)), ([word]) => word),
      )
    : Predicate.hasProperty(node, "children")
      ? Array.flatMap(node.children, wordsIn)
      : [];

/** Decide what to report for a parsed hotspot using only its declarations and the tasks' spec bodies. */
export const separableOf = (
  declarations: ReadonlyArray<Declaration>,
  tasks: ReadonlyArray<HotspotTask>,
): string => {
  if (Array.isReadonlyArrayEmpty(declarations)) return "file declares nothing";
  if (Array.length(declarations) === 1)
    return `reorder the work: only one declaration, ${Array.getUnsafe(declarations, 0).name}`;

  const edges = HashMap.fromIterable(
    Array.map(declarations, ({ name, uses }) => [name, uses] as const),
  );
  const names = Array.map(declarations, ({ name }) => name);
  const reaches = (start: string) => {
    let seen = HashSet.make(start);
    let frontier = [start];
    // loop: traverse until no new declarations are reachable, including across cycles.
    while (Array.isArrayNonEmpty(frontier)) {
      frontier = Array.dedupe(
        Array.filter(
          Array.flatMap(frontier, (name) => Option.getOrElse(HashMap.get(edges, name), () => [])),
          (name) => HashMap.has(edges, name) && !HashSet.has(seen, name),
        ),
      );
      seen = HashSet.union(seen, HashSet.fromIterable(frontier));
    }
    return HashSet.remove(seen, start);
  };
  // A descendant reaches at most what its ancestor reaches. Start at roots so a chain
  // needs one walk, then visit any components entered through cycles.
  const referenced = HashSet.fromIterable(Array.flatMap(declarations, ({ uses }) => uses));
  const roots = Array.filter(names, (name) => !HashSet.has(referenced, name));
  let checked = HashSet.empty<string>();
  const funnel = Array.findFirst(Array.appendAll(roots, names), (name) => {
    if (HashSet.has(checked, name)) return Option.none();
    const reached = reaches(name);
    checked = HashSet.add(HashSet.union(checked, reached), name);
    const count = HashSet.size(reached);
    if (count < FUNNEL * (Array.length(names) - 1)) return Option.none();
    const examples = Array.join(Array.take(reached, 3), ", ");
    return Option.some(
      `reorder the work: ${name} depends on ${examples}${count > 3 ? ` and ${count - 3} others` : ""}`,
    );
  });
  if (Option.isSome(funnel)) return funnel.value;

  const [named, unknown] = Array.partition(
    Array.map(tasks, ({ id, bodies }) => {
      const words = HashSet.fromIterable(
        Array.flatMap(bodies, (body) => wordsIn(fromMarkdown(body))),
      );
      return { id, names: Array.filter(names, (name) => HashSet.has(words, name)) };
    }),
    (task) => (Array.isArrayNonEmpty(task.names) ? Result.succeed(task) : Result.fail(task)),
  );
  const mentioned = Array.dedupe(Array.flatMap(named, (task) => task.names));
  const closure = HashMap.fromIterable(
    Array.map(mentioned, (name) => {
      const reachable = reaches(name);
      return [
        name,
        HashSet.fromIterable(Array.filter(mentioned, (other) => HashSet.has(reachable, other))),
      ] as const;
    }),
  );
  const conflict = Array.findFirst(named, (left, index) =>
    Array.findFirst(Array.drop(named, index + 1), (right) =>
      Array.findFirst(left.names, (a) =>
        Array.findFirst(right.names, (b) => {
          if (a === b) return Option.some(`${left.id} and ${right.id} both name ${a}`);
          if (HashSet.has(HashMap.getUnsafe(closure, a), b))
            return Option.some(`${left.id}'s ${a} depends on ${right.id}'s ${b}`);
          if (HashSet.has(HashMap.getUnsafe(closure, b), a))
            return Option.some(`${right.id}'s ${b} depends on ${left.id}'s ${a}`);
          return Option.none();
        }),
      ),
    ),
  );
  if (Option.isSome(conflict)) return `reorder the work: ${conflict.value}`;
  if (Array.length(named) < 2) return "fewer than two tasks name a declaration";
  const owners = Array.map(named, (task) => `${task.id} ${Array.join(task.names, ", ")}`);
  return `split the file: ${Array.join(owners, "; ")}${
    Array.isArrayNonEmpty(unknown)
      ? `; ${Array.join(
          Array.map(unknown, (task) => task.id),
          ", ",
        )} name none`
      : ""
  }`;
};
