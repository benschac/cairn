import { Array, Option, Schema, String } from "effect";

/** Where a scan is: outside every fence, or inside the one `delimiter` opened. */
export const FenceState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("outside") }),
  Schema.Struct({ delimiter: Schema.String, kind: Schema.Literal("code") }),
  Schema.Struct({
    delimiter: Schema.String,
    kind: Schema.Literal("mermaid"),
    start: Schema.Number,
  }),
]).pipe(Schema.toTaggedUnion("kind"));
export type FenceState = typeof FenceState.Type;

export const outsideFence: FenceState = { kind: "outside" };

const fenceLine = /^\s*(`{3,}|~{3,})\s*([^\s`]*)(.*)$/u;

/** An opening fence may follow the markers of the list items it starts; a closing fence never does. */
const openingLine = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}|~{3,})\s*([^\s`]*)(.*)$/u;

/**
 * An open fence consumes every line until a bare delimiter of the same kind and sufficient length.
 * A backtick fence's info string holds no backtick, so a line that starts with a code span opens nothing.
 */
export const stepFence = (
  state: FenceState,
  line: string,
  index: number,
  mode: "markdown" | "repairDiagram" = "markdown",
): FenceState =>
  Option.match(String.match(FenceState.guards.outside(state) ? openingLine : fenceLine)(line), {
    onNone: () => state,
    onSome: ([, delimiter = "", language = "", rest = ""]) => {
      if (!FenceState.guards.outside(state)) {
        const repairing = mode === "repairDiagram";
        const matches =
          String.startsWith(state.delimiter)(delimiter) &&
          String.isEmpty(language) &&
          String.isEmpty(String.trim(rest));
        return matches || repairing ? outsideFence : state;
      }
      if (String.startsWith("`")(delimiter) && String.includes("`")(rest)) {
        return state;
      }
      return String.toLowerCase(language) === "mermaid"
        ? { kind: "mermaid", delimiter, start: index }
        : { kind: "code", delimiter };
    },
  });

/** A scan with the line that opened the fence it is inside, if it is inside one. */
interface Scan {
  readonly opened: Option.Option<number>;
  readonly state: FenceState;
}

/**
 * The 0-based index of the line that opened the fence a scan of `lines` ends inside, or nothing
 * when every fence closes. There is at most one: an open fence consumes every line after it.
 */
export const unclosedFenceOf = (lines: ReadonlyArray<string>): Option.Option<number> =>
  Array.reduce(
    lines,
    { opened: Option.none(), state: outsideFence },
    ({ opened, state }: Scan, line, index): Scan => {
      const next = stepFence(state, line, index);
      return {
        opened: FenceState.guards.outside(next)
          ? Option.none()
          : Option.orElse(opened, () => Option.some(index)),
        state: next,
      };
    },
  ).opened;
