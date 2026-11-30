import { Schema } from "effect";

export const Reasoning = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);
export type Reasoning = typeof Reasoning.Type;
