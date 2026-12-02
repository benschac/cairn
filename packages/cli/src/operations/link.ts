import { operations, type LinkArg, type Step } from "@prddd/contract";
import { Array, Effect, Layer, Match, Option, Struct } from "effect";
import { planOf } from "../commands/link.ts";
import { viewerBase } from "./serve.ts";
import { layer as gitLayer } from "../git-live.ts";
import { MainCheckout } from "../main-checkout.ts";
import { pathOfArgs, stepsOfArgs } from "../link-args.ts";
import { toolFailure } from "./tool-error.ts";
export const gitOfCheckout = Layer.unwrap(
  Effect.gen(function* () {
    const root = yield* (yield* MainCheckout).root;
    return gitLayer(root);
  }),
);
export const tokensFor = (steps: ReadonlyArray<LinkArg>) =>
  Array.flatMap(steps, (arg): ReadonlyArray<string> => {
    if ("section" in arg) return [arg.section];
    if ("task" in arg) return [arg.task];
    if ("passage" in arg) return [arg.passage.section, "--passage", arg.passage.text];
    if ("lines" in arg)
      return Array.appendAll(arg.lines.old ? ["--old"] : [], [
        "--line",
        arg.lines.start === arg.lines.end
          ? String(arg.lines.start)
          : `${arg.lines.start}-${arg.lines.end}`,
      ]);
    if ("commit" in arg) return ["--commit", arg.commit];
    if ("file" in arg) return ["--file", arg.file];
    if ("stack" in arg) return ["--stack", arg.stack];
    if ("segment" in arg) return ["--segment", arg.segment];
    if ("turn" in arg) return ["--turn", arg.turn];
    return ["--note", arg.note];
  });
const rendered = (step: Step): Option.Option<LinkArg> =>
  Match.value(step).pipe(
    Match.discriminatorsExhaustive("kind")({
      section: ({ id }) => Option.some<LinkArg>({ section: id }),
      task: ({ id }) => Option.some<LinkArg>({ task: id }),
      passage: ({ section, quote }) => Option.some<LinkArg>({ passage: { section, text: quote } }),
      diff: () => Option.none<LinkArg>(),
      commit: ({ sha }) => Option.some<LinkArg>({ commit: sha }),
      file: ({ path }) => Option.some<LinkArg>({ file: path }),
      lines: ({ start, end, side }) =>
        Option.some<LinkArg>({ lines: { start, end, old: side === "old" } }),
      stack: ({ root }) => Option.some<LinkArg>({ stack: root }),
      segment: ({ root }) => Option.some<LinkArg>({ segment: root }),
      turn: ({ session, turn }) => Option.some<LinkArg>({ turn: `${session}/${turn}` }),
      note: ({ id }) => Option.some<LinkArg>({ note: id }),
      statement: () => Option.none<LinkArg>(),
    }),
  );
export const linkError = toolFailure(
  "invalid-link",
  "Check the section, task and order of the viewer link arguments.",
);
/** The CLI's existing parser also owns errors for malformed positional/flag combinations. */
export const argumentsFor = Effect.fn("link.arguments")(function* (tokens: ReadonlyArray<string>) {
  const plan = yield* planOf;
  const steps = yield* Effect.fromResult(stepsOfArgs(tokens, plan));
  return Array.getSomes(Array.map(steps, rendered));
}, Effect.mapError(linkError));
export const linkOperation = Struct.assign(operations.link, {
  run: Effect.fn("link.operation")(function* (input: typeof operations.link.input.Type) {
    const plan = yield* planOf;
    const path = yield* Effect.fromResult(pathOfArgs(tokensFor(input.steps), plan));
    const base = input.base === null ? yield* viewerBase : input.base;
    return { path, url: base + path };
  }, Effect.mapError(linkError)),
});

export const liveLinkOperation = Struct.assign(linkOperation, {
  run: (input: typeof operations.link.input.Type) =>
    linkOperation.run(input).pipe(Effect.provide(gitOfCheckout), Effect.mapError(linkError)),
});
