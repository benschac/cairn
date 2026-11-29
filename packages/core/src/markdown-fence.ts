import { Option, String } from "effect";

export type FenceState =
  | { readonly kind: "outside" }
  | { readonly kind: "code"; readonly delimiter: string }
  | { readonly kind: "mermaid"; readonly delimiter: string; readonly start: number };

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
      if (state.kind !== "outside") {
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
