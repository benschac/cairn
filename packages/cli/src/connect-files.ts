import { ConnectionJson } from "@prddd/contract";
import { Effect, FileSystem, Option, Path, Schema, String } from "effect";
import { MainCheckout } from "./main-checkout.ts";
import { ConnectError } from "./hosted-client.ts";

export const checkedConnectEntry = Effect.fn("connect.checkedEntry")(function* (
  file: string,
  type: "Directory" | "File",
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.lstat(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  );
  if (Option.isSome(info) && info.value.type !== type)
    return yield* new ConnectError({
      message: "The connect path must be a regular " + String.toLowerCase(type) + ": " + file,
    });
  return Option.isSome(info);
});

export const connectedRepo = Effect.gen(function* () {
  const root = yield* (yield* MainCheckout).root;
  const path = yield* Path.Path;
  const directory = path.join(root, ".cairn");
  const file = path.join(directory, "connect.json");
  yield* checkedConnectEntry(directory, "Directory");
  yield* checkedConnectEntry(file, "File");
  const fs = yield* FileSystem.FileSystem;
  const existing = yield* fs.readFileString(file).pipe(
    Effect.flatMap(Schema.decodeEffect(ConnectionJson)),
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  );
  return { root, directory, file, existing };
});
