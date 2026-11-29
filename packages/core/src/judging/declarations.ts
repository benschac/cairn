import { Array, Option, String, Struct, pipe } from "effect";

/**
 * Where the scanner is: in code, with the braces and parentheses it has opened there, or inside a
 * comment, a string, a template literal, a regular expression or a regular expression's character
 * class.
 */
interface Context {
  readonly kind: "block" | "class" | "code" | "double" | "line" | "regex" | "single" | "template";
  readonly braces: number;
  /** For each parenthesis open, whether it holds the condition of an `if`, `while`, `for` or `with`. */
  readonly parens: ReadonlyArray<boolean>;
}

interface Scan {
  /** The contexts around `at`, outermost first. Empty at the top level. */
  readonly around: ReadonlyArray<Context>;
  readonly at: Context;
  /** The last character of code that was not white space, and the word it ends, if any. */
  readonly last: string;
  readonly word: string;
  /** The character before was a backslash inside a literal. */
  readonly escaped: boolean;
  /** Characters the token before has already taken: the second of `//`, `/*`, `*\/` or `${`. */
  readonly skip: number;
}

const CODE: Context = { braces: 0, kind: "code", parens: [] };
const inside = (kind: Context["kind"]): Context => ({ braces: 0, kind, parens: [] });

/** After one of these, or at the start, a `/` opens a regular expression rather than dividing. */
const BEFORE_REGEX = "(,=:[!&|?{};+-*%<>~^";
const KEYWORDS_BEFORE_REGEX = [
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
];
/** After the condition of one of these, a statement starts, so a `/` opens a regular expression. */
const CONTROL = ["for", "if", "while", "with"];
const WORD = /^[\w$]$/u;
const SPACE = /^\s$/u;

const enter = (scan: Scan, context: Context, skip = 0): Scan =>
  Struct.assign(scan, { around: Array.append(scan.around, scan.at), at: context, skip });

const leave = (scan: Scan, skip = 0): Scan =>
  Option.match(Array.last(scan.around), {
    onNone: () => Struct.assign(scan, { at: CODE, skip }),
    onSome: (outer) =>
      Struct.assign(scan, { around: Array.dropRight(scan.around, 1), at: outer, skip }),
  });

/** The step from `scan` over `char`, with `next` the character after it. */
const step = (scan: Scan, char: string, next: string): Scan => {
  if (scan.skip > 0) {
    return Struct.assign(scan, { skip: scan.skip - 1 });
  }
  const { at } = scan;
  if (at.kind === "line") {
    return char === "\n" ? leave(scan) : scan;
  }
  if (at.kind === "block") {
    return char === "*" && next === "/" ? leave(scan, 1) : scan;
  }
  if (at.kind !== "code") {
    if (scan.escaped) {
      return Struct.assign(scan, { escaped: false });
    }
    if (char === "\\") {
      return Struct.assign(scan, { escaped: true });
    }
    const closes =
      (at.kind === "single" && (char === "'" || char === "\n")) ||
      (at.kind === "double" && (char === '"' || char === "\n")) ||
      (at.kind === "template" && char === "`") ||
      (at.kind === "regex" && (char === "/" || char === "\n")) ||
      (at.kind === "class" && (char === "]" || char === "\n"));
    if (closes) {
      // A literal ends like a value does, so a `/` after it divides.
      return Struct.assign(leave(scan), { last: char, word: "" });
    }
    if (at.kind === "template" && char === "$" && next === "{") {
      return enter(scan, CODE, 1);
    }
    return at.kind === "regex" && char === "[" ? enter(scan, inside("class")) : scan;
  }
  if (char === "/" && next === "/") {
    return enter(scan, inside("line"), 1);
  }
  if (char === "/" && next === "*") {
    return enter(scan, inside("block"), 1);
  }
  const regexAllowed =
    String.isEmpty(scan.last) ||
    String.includes(scan.last)(BEFORE_REGEX) ||
    Array.contains(KEYWORDS_BEFORE_REGEX, scan.word);
  const opened =
    char === "'"
      ? Option.some(inside("single"))
      : char === '"'
        ? Option.some(inside("double"))
        : char === "`"
          ? Option.some(inside("template"))
          : char === "/" && regexAllowed
            ? Option.some(inside("regex"))
            : Option.none<Context>();
  if (Option.isSome(opened)) {
    return enter(scan, opened.value);
  }
  if (char === "}" && at.braces === 0 && Array.isReadonlyArrayNonEmpty(scan.around)) {
    // The `}` that closes a template literal's `${`.
    return leave(scan);
  }
  const braces = char === "{" ? at.braces + 1 : char === "}" ? at.braces - 1 : at.braces;
  const parens =
    char === "("
      ? Array.append(at.parens, Array.contains(CONTROL, scan.word))
      : char === ")"
        ? Array.dropRight(at.parens, 1)
        : at.parens;
  const endsCondition = char === ")" && Option.getOrElse(Array.last(at.parens), () => false);
  const word = WORD.test(char) ? (WORD.test(scan.last) ? `${scan.word}${char}` : char) : "";
  const inner = Struct.assign(at, { braces, parens });
  return SPACE.test(char)
    ? Struct.assign(scan, { at: inner })
    : Struct.assign(scan, { at: inner, last: endsCondition ? ";" : char, word });
};

const topLevel = (scan: Scan) => scan.at.kind === "code" && Array.isReadonlyArrayEmpty(scan.around);

/**
 * `source` with every character outside top-level code, in comments, strings, template literals and
 * regular expressions, turned into a space, and the depth of braces at each character: `-1` for one
 * that is not top-level code. Line breaks stay, so a line is where it was.
 */
const codeOf = (source: string) => {
  // UTF-16 code units, so a position here is a position in the string a match gives.
  const chars = String.split("")(source);
  const start: Scan = { around: [], at: CODE, escaped: false, last: "", skip: 0, word: "" };
  const [, kept] = Array.mapAccum(chars, start, (scan, char, at) => {
    const after = step(
      scan,
      char,
      Option.getOrElse(Array.get(chars, at + 1), () => ""),
    );
    const top = topLevel(scan) && topLevel(after);
    return [
      after,
      [top || char === "\n" ? char : " ", top ? scan.at.braces : -1] as const,
    ] as const;
  });
  return {
    code: Array.join(
      Array.map(kept, ([char]) => char),
      "",
    ),
    depths: Array.map(kept, ([, depth]) => depth),
  };
};

/** A line that starts a declaration: its name, or the bracket that opens its binding pattern. */
const DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:(?:(?:const\s+enum|enum|const|let|var|class|interface|type|namespace)\s+|function(?:\s*\*\s*|\s+))([A-Za-z_$][\w$]*)|(?:const|let|var)\s*([{[]))/gmu;
const PATTERN_TOKEN = /[A-Za-z_$][\w$]*|\.\.\.|[{}[\]():,=]/gu;
const OPENERS = ["{", "[", "("];
const CLOSERS = ["}", "]", ")"];

/**
 * The names a binding pattern such as `{ read, write: put, ...rest }` or `[first, second = 0]`
 * binds, read from the bracket at `from` in `code` to the one that closes it. A key before `:`,
 * a computed key such as `[keys.name]` in an object pattern and a default after `=` bind nothing.
 */
const bindingsOf = (code: string, from: number): ReadonlyArray<string> => {
  let names = Array.empty<string>();
  let pending = Option.none<string>();
  let depth = 0;
  let brackets = Array.empty<string>();
  // What is being skipped, a default or a computed key, and the depth it started at.
  let skipping = Option.none<{ readonly depth: number; readonly key: boolean }>();
  // loop: reads tokens only as far as the bracket that closes the pattern
  for (const [token] of String.matchAll(PATTERN_TOKEN)(String.slice(from)(code))) {
    const opens = Array.contains(OPENERS, token);
    const closes = Array.contains(CLOSERS, token);
    const after = opens ? depth + 1 : closes ? depth - 1 : depth;
    const inObject = Option.exists(Array.last(brackets), (bracket) => bracket === "{");
    if (Option.isSome(skipping)) {
      const ends = skipping.value.key
        ? closes && after === skipping.value.depth
        : (token === "," || closes) && depth === skipping.value.depth;
      skipping = ends ? Option.none() : skipping;
    } else if (token === ":") {
      pending = Option.none();
    } else if (token === "=" || token === "," || opens || closes) {
      names = Array.appendAll(names, Option.toArray(pending));
      pending = Option.none();
      skipping =
        token === "=" || (token === "[" && inObject)
          ? Option.some({ depth, key: token === "[" })
          : Option.none();
    } else if (token !== "...") {
      names = Array.appendAll(names, Option.toArray(pending));
      pending = Option.some(token);
    }
    brackets = opens
      ? Array.append(brackets, token)
      : closes
        ? Array.dropRight(brackets, 1)
        : brackets;
    depth = after;
    if (depth === 0) {
      break;
    }
  }
  return names;
};

/**
 * The names a JavaScript or TypeScript file declares at its top level, in order, each once: each
 * `const`, `let`, `var`, `function`, `class`, `interface`, `type`, `enum` and `namespace`
 * that starts a line at its first column outside any braces, exported or not, and each name a
 * top-level binding pattern binds. Comments, strings, template literals and regular expressions are
 * skipped, so a declaration quoted inside one is not read. JSX is not read.
 */
export const declarationsOf = (source: string): ReadonlyArray<string> => {
  const { code, depths } = codeOf(source);
  return Array.dedupe(
    Array.flatMap(Array.fromIterable(String.matchAll(DECLARATION)(code)), (found) =>
      pipe(
        Option.fromUndefinedOr(found.index),
        Option.filter((at) => Option.exists(Array.get(depths, at), (depth) => depth === 0)),
        Option.match({
          onNone: () => [],
          onSome: (at) =>
            Option.match(Option.fromUndefinedOr(found[1]), {
              onNone: () => bindingsOf(code, at + String.length(found[0]) - 1),
              onSome: (name) => [name],
            }),
        }),
      ),
    ),
  );
};
