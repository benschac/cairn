import { Array, Data, Effect, Runtime, Schema } from "effect";

import type { PullRequest } from "./plan.ts";

export class PushRefused extends Schema.TaggedError<
  PushRefused,
  { readonly brand: unique symbol }
>()("PushRefused", {
  restored: Schema.Int,
  detail: Schema.String,
  unresolved: Schema.Array(
    Schema.Struct({ number: Schema.Int, base: Schema.String, detail: Schema.String }),
  ),
}) {
  override readonly [Runtime.errorReported] = false;
  override get message() {
    const summary = `Nothing landed; restored ${this.restored} base branches. ${this.detail}`;
    return Array.match(this.unresolved, {
      onEmpty: () => summary,
      onNonEmpty: (bases) =>
        Array.join(
          Array.prepend(
            Array.map(
              bases,
              ({ number, base, detail }) => `Could not restore #${number} to ${base}: ${detail}`,
            ),
            summary,
          ),
          "\n",
        ),
    });
  }
}

type PublishPhase = Data.TaggedEnum<{
  Retargeting: {
    remaining: Array.NonEmptyReadonlyArray<PullRequest>;
    moved: readonly PullRequest[];
  };
  Pushing: { moved: readonly PullRequest[] };
  Restoring: { moved: readonly PullRequest[]; detail: string };
  Pushed: {};
}>;
const Phase = Data.taggedEnum<PublishPhase>();

const nextBase = (remaining: readonly PullRequest[], moved: readonly PullRequest[]) =>
  Array.isReadonlyArrayNonEmpty(remaining)
    ? Phase.Retargeting({ remaining, moved })
    : Phase.Pushing({ moved });

/** Only retargeting and pushing can enter rollback. Successful publication drops the undo list. */
export const publishStack = <E, R>(
  retarget: readonly PullRequest[],
  commands: {
    readonly retarget: (pull: PullRequest) => Effect.Effect<unknown, E, R>;
    readonly push: Effect.Effect<unknown, E, R>;
    readonly restore: (pull: PullRequest) => Effect.Effect<unknown, E, R>;
    readonly detail: (error: E) => string;
  },
) => {
  const run = (phase: PublishPhase): Effect.Effect<void, PushRefused, R> =>
    Phase.$match(phase, {
      Retargeting: ({ remaining: [pull, ...rest], moved }) =>
        commands.retarget(pull).pipe(
          Effect.match({
            onSuccess: () => nextBase(rest, Array.append(moved, pull)),
            onFailure: (error) => Phase.Restoring({ moved, detail: commands.detail(error) }),
          }),
          Effect.flatMap(run),
        ),
      Pushing: ({ moved }) =>
        commands.push.pipe(
          Effect.match({
            onSuccess: () => Phase.Pushed(),
            onFailure: (error) => Phase.Restoring({ moved, detail: commands.detail(error) }),
          }),
          Effect.flatMap(run),
        ),
      Restoring: ({ moved, detail }) =>
        Effect.gen(function* () {
          const [restored, unresolved] = yield* Effect.partition(moved, (pull) =>
            commands.restore(pull).pipe(
              Effect.mapError((error) => ({
                number: pull.number,
                base: pull.baseRefName,
                detail: commands.detail(error),
              })),
            ),
          );
          return yield* new PushRefused({ restored: Array.length(restored), detail, unresolved });
        }),
      Pushed: () => Effect.void,
    });
  return run(nextBase(retarget, []));
};
