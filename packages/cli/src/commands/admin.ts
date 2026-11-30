import { HostedOrigin } from "@prddd/contract";
import { maxArchiveParts, readArchive } from "@prddd/contract/hosted/archive";
import { randomUUID } from "node:crypto";
import { Array, Config, Console, Effect, FileSystem, Number, Path, Schema, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const originFlag = Flag.String("origin").pipe(Flag.withDescription("The deployment origin"));
/** The size of each part a restore uploads, well under Cloudflare's 100 MB request body limit. */
const restorePartBytes = 32 * 1024 * 1024;
/** An archive needs more parts than the Worker accepts in one restore. */
class ArchiveTooLarge extends Schema.TaggedError<ArchiveTooLarge>()("ArchiveTooLarge", {
  bytes: Schema.Number,
  limit: Schema.Number,
}) {
  override get message() {
    return `A restore takes an archive of at most ${this.limit} bytes (${maxArchiveParts} parts); this one is ${this.bytes} bytes.`;
  }
}
const send = Effect.fn("admin.send")(function* (
  origin: string,
  action: "backup" | "restore",
  file: string,
  partBytes: number,
) {
  const base = yield* Schema.decodeEffect(HostedOrigin)(origin);
  const token = yield* Config.Redacted("PRDDD_OPERATOR_TOKEN");
  const url = new URL(`/api/admin/${action}`, base);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const transport = yield* HttpClient.HttpClient;
  const client = HttpClient.filterStatusOk(transport);
  if (action === "backup") {
    const response = yield* client.execute(
      HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(token)),
    );
    const temporary = yield* fs.makeTempFileScoped({
      directory: path.dirname(file),
      prefix: ".cairn-backup-",
    });
    yield* fs.chmod(temporary, 0o600);
    yield* Stream.run(response.stream, fs.sink(temporary));
    // A body that ended early still arrives as a 2xx; only its trailer shows it is whole.
    yield* readArchive(fs.stream(temporary), () => Effect.void);
    yield* fs.rename(temporary, file);
    yield* Console.log(`Saved backup to ${file}`);
    return;
  }
  // Cloudflare refuses a request body over 100 MB, so the archive goes up in bounded parts.
  const { size } = yield* fs.stat(file);
  const bytes = globalThis.Number(size);
  // The Worker refuses a part number past its limit, so a larger archive fails before the first part.
  const parts = yield* Effect.succeed(Number.max(1, Math.ceil(bytes / partBytes))).pipe(
    Effect.filterOrFail(
      (count) => count <= maxArchiveParts,
      () => new ArchiveTooLarge({ bytes, limit: maxArchiveParts * partBytes }),
    ),
  );
  const run = randomUUID();
  yield* Effect.forEach(
    Array.range(0, parts - 1),
    (part) =>
      HttpClientRequest.bodyFile(
        HttpClientRequest.put(new URL(`/api/admin/restore/${run}/${part}`, base)),
        file,
        { offset: part * partBytes, bytesToRead: partBytes, contentType: "application/x-ndjson" },
      ).pipe(
        Effect.flatMap((request) => client.execute(HttpClientRequest.bearerToken(request, token))),
      ),
    { discard: true },
  );
  const response = yield* client.execute(
    HttpClientRequest.post(new URL(`/api/admin/restore/${run}`, base)).pipe(
      HttpClientRequest.setUrlParam("parts", String(parts)),
      HttpClientRequest.bearerToken(token),
    ),
  );
  const receipt = yield* response.text;
  yield* Console.log(receipt);
});
export const transfer = (
  base: string,
  action: "backup" | "restore",
  file: string,
  partBytes = restorePartBytes,
) =>
  send(base, action, file, partBytes).pipe(
    Effect.scoped,
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  );
export const adminCommand = Command.make("admin").pipe(
  Command.withDescription("Back up and restore a hosted deployment"),
  Command.withSubcommands([
    Command.make("backup", { origin: originFlag, out: Flag.String("out") }, ({ origin, out }) =>
      transfer(origin, "backup", out),
    ).pipe(
      Command.withDescription(
        "Download a deployment backup to a private file while writes are paused",
      ),
    ),
    Command.make("restore", { origin: originFlag, input: Flag.String("in") }, ({ origin, input }) =>
      transfer(origin, "restore", input),
    ).pipe(Command.withDescription("Restore a backup into a deployment with no workspaces")),
  ]),
);
