import { Console, Effect, Path } from "effect";
import { Command } from "effect/cli";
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

export const initCommand = Command.make("init", {}, () =>
  runOperation(initOperation, {}).pipe(reportOperationError, Effect.andThen(confirmation)),
).pipe(Command.withDescription("Create .cairn/ with a PRD template, an events log and a config"));
