import { Array, Console, Effect, Path } from "effect";
import { Command, Flag } from "effect/cli";
import { initOperation, initialize } from "../operations/init.ts";
import { runOperation } from "../operations/run.ts";
import { reportOperationError } from "../operations/cli.ts";
import { replaceFile } from "../atomic-write.ts";
import { MainCheckout } from "../main-checkout.ts";
export {
  AlreadyInitialized,
  CAIRN_DIRECTORY,
  IGNORED_LINE,
  DEFAULT_CONFIG,
  withIgnoredLine,
} from "../operations/init.ts";

const confirmation = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = yield* (yield* MainCheckout).root;
  const directory = path.join(root, ".cairn");
  yield* Console.log(`Created ${directory}. Write your PRD in ${path.join(directory, "prd.md")}.`);
});

export const init = () =>
  initialize(replaceFile, (_draft, _files, rename) => rename).pipe(Effect.andThen(confirmation));

export const initCommand = Command.make(
  "init",
  {
    agentFiles: Flag.Boolean("agent-files").pipe(
      Flag.withDescription(
        "Write the cairn skill and the AGENTS.md block; pass --no-agent-files to leave them out",
      ),
      Flag.withDefault(true),
    ),
  },
  ({ agentFiles }) =>
    runOperation(initOperation, { agentFiles }).pipe(
      reportOperationError,
      Effect.flatMap(({ created, agentFiles: changes }) =>
        Effect.gen(function* () {
          if (Array.isReadonlyArrayNonEmpty(created)) yield* confirmation;
          yield* Effect.forEach(changes, ({ change, path }) => Console.log(`${change}  ${path}`), {
            discard: true,
          });
        }),
      ),
    ),
).pipe(
  Command.withDescription(
    "Create .cairn/ with a PRD template, an events log and a config, and the agent files; run again to refresh the agent files",
  ),
);
