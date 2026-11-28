import { Me, MyWorkspace } from "@cairn/contract/hosted";
import { Effect, Option, Record, Result, Schema } from "effect";
import { vi } from "vitest";

import { HostedMessage } from "../../src/hosted/message.ts";
import { Identity, type Way } from "../../src/hosted/model.ts";
import { hostedMessage } from "../../src/message.ts";

// What the hosted shell's tests share: the hosted build, a stub server, and the workspaces and
// answers of a person who has signed in or not.

/** The viewer as the hosted build: `__CAIRN_SOURCE__` names that source for as long as `effect` runs. */
export const inHostedBuild = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.sync(() => vi.stubGlobal("__CAIRN_SOURCE__", "hosted")).pipe(
    Effect.flatMap(() => effect),
    Effect.ensuring(Effect.sync(() => vi.unstubAllGlobals())),
  );

/** A server that answers every request the same way, on a page that has an origin. */
export const answering = (body: string, status: number) =>
  Effect.sync(() => {
    vi.stubGlobal("location", new URL("https://cairn.test/"));
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(body, { status })));
  });

/** A server that answers each path with its own reply, and any other path `404`, on a page that has an origin. */
export const answeringEach = (
  replies: Readonly<Record<string, { readonly body: string; readonly status: number }>>,
) =>
  Effect.sync(() => {
    vi.stubGlobal("location", new URL("https://cairn.test/"));
    vi.stubGlobal("fetch", (url: URL | string) => {
      const reply = Option.getOrElse(Record.get(replies, new URL(String(url)).pathname), () => ({
        body: "",
        status: 404,
      }));
      return Promise.resolve(new Response(reply.body, { status: reply.status }));
    });
  });

const workspaceOf = (id: string, name: string, kind: "personal" | "team") => ({
  createdAt: "2026-11-01T10:00:00.000Z",
  id,
  kind,
  name,
  plan: "free",
  role: "owner",
});

/** Ada's personal workspace, as the server sends it. */
export const PERSONAL = workspaceOf("w_aaaaaaaaaaaa", "Ada's workspace", "personal");

/** A team workspace named Acme, as the server sends it. */
export const ACME = workspaceOf("w_bbbbbbbbbbbb", "Acme", "team");

/** The workspace `POST /api/workspaces` answers with. */
export const decodeWorkspace = Schema.decodeUnknownSync(MyWorkspace);

/** Ada, with these workspaces and these documents shared with her. */
export const meOf = (
  workspaces: ReadonlyArray<typeof PERSONAL>,
  sharedWithMe: ReadonlyArray<{
    readonly access: string;
    readonly id: string;
    readonly title: string;
    readonly workspaceName: string;
  }> = [],
) =>
  Schema.decodeUnknownSync(Me)({
    sharedWithMe,
    user: { email: "ada@example.com", id: "u_ada", image: null, name: "Ada" },
    workspaces,
  });

/** The first `GET /api/me`, answered with a signed-in person. */
export const signedIn = (me: Me, maybeLast: Option.Option<string> = Option.none()) =>
  hostedMessage(
    HostedMessage.SettledLoadMe({ result: Result.succeed(Identity.SignedIn({ maybeLast, me })) }),
  );

/** The first `GET /api/me`, answered `401`, with the ways the screen offers. */
export const signedOut = (ways: ReadonlyArray<Way>) =>
  hostedMessage(
    HostedMessage.SettledLoadMe({ result: Result.succeed(Identity.SignedOut({ ways })) }),
  );
