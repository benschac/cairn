import { Option, Record, Schema } from "effect";

/**
 * Where the viewer gets its data, chosen once when it is built and never inferred: the demo's
 * bundled trace, `cairn serve` on the same machine, or the hosted service.
 */
export const Source = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("demo") }),
  Schema.Struct({ kind: Schema.Literal("local") }),
  Schema.Struct({ kind: Schema.Literal("hosted") }),
]);
export type Source = typeof Source.Type;

/**
 * The sources by the name a build gives them: `--mode demo`, `--mode hosted` and `--mode serve`, the
 * build `cairn serve` serves. Vite refuses `local` as a mode, because `.env.local` is a file, so
 * the local source's mode is `serve`; `local` still names it where no mode is involved, as in
 * `CAIRN_SOURCE`.
 */
const SOURCES: Record<string, Source> = {
  demo: { kind: "demo" },
  hosted: { kind: "hosted" },
  local: { kind: "local" },
  serve: { kind: "local" },
};

/** The source a mode (or `CAIRN_SOURCE`) names, or none for a name that names no source. */
export const sourceOfMode = (mode: string): Option.Option<Source> => Record.get(SOURCES, mode);

/**
 * Whether a source hands the viewer its trace in one load, as the demo's bundled file and the
 * hosted service's API do. Only `cairn serve` is polled: its first poll is its first load.
 */
export const loadsOnce = (source: Source): boolean => source.kind !== "local";
