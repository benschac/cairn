import { String } from "effect";

/** A note's label as a person reads it: `breaks_spec` is `breaks spec`. */
export const labelText = (label: string): string => String.replace(/_/gu, " ")(label);
