import { Option, Schema, String } from "effect";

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

/** An open fence consumes every line until a bare delimiter of the same kind and sufficient length. */
export const stepFence = (
  state: FenceState,
  line: string,
  index: number,
  mode: "markdown" | "repairDiagram" = "markdown",
): FenceState =>
  Option.match(String.match(fenceLine)(line), {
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
      return String.toLowerCase(language) === "mermaid"
        ? { kind: "mermaid", delimiter, start: index }
        : { kind: "code", delimiter };
    },
  });
