import { HostedOrigin } from "@prddd/contract";
import { readArchive } from "@prddd/contract/hosted/archive";
import { Config, Console, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const originFlag = Flag.String("origin").pipe(Flag.withDescription("The deployment origin"));
const send = Effect.fn("admin.send")(function* (
  origin: string,
  action: "backup" | "restore",
  file: string,
) {
  const base = yield* Schema.decodeEffect(HostedOrigin)(origin);
  const token = yield* Config.Redacted("CAIRN_OPERATOR_TOKEN");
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
  const request = yield* HttpClientRequest.bodyFile(HttpClientRequest.post(url), file, {
    contentType: "application/x-ndjson",
  });
  const response = yield* client.execute(HttpClientRequest.bearerToken(request, token));
  const receipt = yield* response.text;
  yield* Console.log(receipt);
});
export const transfer = (base: string, action: "backup" | "restore", file: string) =>
  send(base, action, file).pipe(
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
