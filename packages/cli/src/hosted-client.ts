import { HostedOrigin } from "@prddd/contract";
import { DocumentId, HostedApi, WorkspaceId } from "@prddd/contract/hosted";
import { Clock, Console, Effect, Option, Redacted, Schema, String } from "effect";
import { HttpApiClient } from "effect/http-api";
import { HttpClient, HttpClientRequest } from "effect/http";

export class ConnectError extends Schema.TaggedError<ConnectError>()("ConnectError", {
  message: Schema.String,
}) {}
const refuse = (message: string) => new ConnectError({ message });

/** Accept browser document addresses, restricting cleartext credentials to a local development origin. */
export const documentAddress = (address: string) =>
  Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => new URL(address),
      catch: () => refuse("Copy the PRD address from the hosted viewer."),
    });
    if (url.username !== "" || url.password !== "")
      return yield* refuse("Copy the PRD address without a name or password in it.");
    if (!Schema.is(HostedOrigin)(url.origin))
      return yield* refuse(
        `The ${String.slice(0, -1)(url.protocol)} scheme is refused${url.host === "" ? "" : ` for ${url.host}`}: use https, or http on localhost or 127.0.0.1.`,
      );
    const match = /^\/w\/([^/]+)\/d\/(doc_[a-z0-9]{12})(?:-[^/]*)?(?:\/|$)/u.exec(url.pathname);
    const workspace = Schema.decodeUnknownOption(WorkspaceId)(match?.[1]),
      document = Schema.decodeUnknownOption(DocumentId)(match?.[2]);
    if (Option.isNone(workspace) || Option.isNone(document))
      return yield* refuse("Copy the PRD address from the hosted viewer.");
    return { origin: url.origin, workspaceId: workspace.value, documentId: document.value };
  });
export const apiFor = (origin: string, token: Redacted.Redacted) =>
  HttpApiClient.make(HostedApi, {
    baseUrl: origin,
    transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
  });
const Device = Schema.Struct({
  device_code: Schema.RedactedFromValue(Schema.NonEmptyString),
  user_code: Schema.NonEmptyString,
  verification_uri: Schema.NonEmptyString,
  expires_in: Schema.Int.check(Schema.isGreaterThan(0)),
  interval: Schema.Int.check(Schema.isGreaterThan(0)),
});
const Token = Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.NonEmptyString) });
const Failure = Schema.Struct({ error: Schema.String });
const post = Effect.fn("device.post")(function* (origin: string, path: string, body: unknown) {
  const client = yield* HttpClient.HttpClient;
  const request = yield* HttpClientRequest.bodyJson(
    HttpClientRequest.post(origin + "/api/auth/device/" + path),
    body,
  );
  const response = yield* client.execute(request);
  return yield* response.json;
});
/** OAuth device grant under the hosted Better Auth device authorization plugin. */
export const signInDevice = Effect.fn("connect.signInDevice")(function* (origin: string) {
  const client_id = "prddd-cli";
  const response = yield* post(origin, "code", { client_id });
  const device = yield* Schema.decodeUnknownEffect(Device)(response).pipe(
    Effect.mapError(() => refuse("Device sign-in is unavailable at this origin.")),
  );
  const verify = yield* Effect.try({
    try: () => new URL(device.verification_uri, origin),
    catch: () => refuse("The sign-in address is invalid."),
  });
  if (verify.origin !== origin || verify.username !== "" || verify.password !== "")
    return yield* refuse("The sign-in address must belong to the connected origin.");
  yield* Console.log(`Open ${verify.href} and enter ${device.user_code}.`);
  const until = (yield* Clock.currentTimeMillis) + device.expires_in * 1000;
  let delay = device.interval;
  // loop: the server can slow polling, approve, deny or expire the same device code.
  while ((yield* Clock.currentTimeMillis) < until) {
    yield* Effect.sleep(delay * 1000);
    if ((yield* Clock.currentTimeMillis) >= until) break;
    const output = yield* post(origin, "token", {
      client_id,
      device_code: Redacted.value(device.device_code),
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    const token = Schema.decodeUnknownOption(Token)(output);
    if (Option.isSome(token)) return token.value.access_token;
    const failure = Schema.decodeUnknownOption(Failure)(output);
    if (Option.isNone(failure))
      return yield* refuse("Device sign-in returned an invalid response.");
    if (failure.value.error === "slow_down") delay += 5;
    else if (failure.value.error !== "authorization_pending")
      return yield* refuse("Device sign-in was denied or expired.");
  }
  return yield* refuse("The device code expired. Run prd connect again.");
});
