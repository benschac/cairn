import { it, expect } from "@effect/vitest";
import { Array, Effect, Stream, String } from "effect";
import { archive, readArchive, type Entry } from "@prddd/contract/hosted/archive";

const example: Entry = { type: "d1", table: "workspaces", row: { id: "ws", name: "Café 🪨" } };
const splitBytes = (source: string) =>
  Stream.fromIterable(
    Array.map(Array.fromIterable(new TextEncoder().encode(source)), (byte) => Uint8Array.of(byte)),
  );
it.effect(
  "a streamed archive round-trips across split UTF-8 characters and detects altered, missing and trailing records",
  () =>
    Effect.gen(function* () {
      const content = yield* archive("test", Stream.make(example)).pipe(
        Stream.decodeText(),
        Stream.mkString,
      );
      const collected: Entry[] = [];
      const counts = yield* readArchive(splitBytes(content), (entry) =>
        Effect.sync(() => {
          collected.push(entry);
        }),
      );
      expect(counts).toEqual({ d1: 1, room: 0 });
      expect(collected).toEqual([example]);
      yield* Effect.forEach(
        [
          String.replace("Café", "Cafe")(content),
          String.replace('"room":0', '"room":1')(content),
          String.replaceAll("\n", "\r\n")(content),
          String.slice(0, -1)(content),
          String.split("\n")(content)[0] + "\n",
          content + "{}\n",
        ],
        (bad) =>
          Effect.gen(function* () {
            const error = yield* Effect.flip(readArchive(splitBytes(bad), () => Effect.void));
            expect(error.name).toBe("InvalidArchive");
          }),
      );
    }),
);
