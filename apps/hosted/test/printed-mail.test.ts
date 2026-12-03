import { expect, it } from "@effect/vitest";
import { Me } from "@prddd/contract/hosted";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  Array,
  Console,
  Effect,
  HashSet,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  String,
  Struct,
} from "effect";
import { HttpRouter } from "effect/http";
import { vi } from "vitest";

import { AccountSettings, authOptions, signInMail } from "../src/auth.ts";
import { HostedEnv } from "../src/env.ts";
import { ReportedFailures } from "../src/http/reported-failures.ts";
import { Routes } from "../src/http/routes.ts";
import { Mailer, printedLine, type Mail } from "../src/mailer.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      readonly MIGRATIONS: D1Migration[];
    }
  }
}

// A local run: the domain is `localhost`, the origin is the viewer's address over plain `http`, and
// mail is printed. The `MAIL` binding is one that fails the test if anything calls it.
const origin = "http://localhost:4460";
const mailSend = vi.fn<() => Promise<never>>(() =>
  Promise.reject(new Error("the MAIL binding was called")),
);
const local = Struct.assign(env, {
  MAIL: { send: mailSend },
  PRDDD_DOMAIN: "localhost",
  PRDDD_MAIL: "print",
  PRDDD_ORIGIN: origin,
  PRDDD_PAYMENTS: "fixture",
});
const bindings = HostedEnv.layer(local);
const web = HttpRouter.toWebHandler(
  Routes.pipe(
    Layer.provide(
      Layer.mergeAll(
        bindings,
        AccountSettings.layer.pipe(Layer.provide(bindings)),
        Mailer.layer.pipe(Layer.provide(bindings)),
      ),
    ),
    Layer.provide(ReportedFailures),
  ),
);

const migrate = Effect.promise(() => applyD1Migrations(env.DB, env.MIGRATIONS));

/** What the Worker printed while `effect` ran: the first argument of each `console.log`. */
const printedDuring = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => vi.spyOn(globalThis.console, "log").mockImplementation(() => undefined)),
    (spy) =>
      Effect.map(effect, (result) => ({
        result,
        lines: Array.map(spy.mock.calls, ([line]) => `${line}`),
      })),
    (spy) => Effect.sync(() => spy.mockRestore()),
  );

/** Asks for a sign-in link as the sign-in screen does. */
const askForLink = Effect.fn("askForLink")(function* (email: string) {
  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    email,
    callbackURL: "/",
  });
  return yield* Effect.promise(() =>
    web.handler(
      new Request(`${origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body,
      }),
    ),
  );
});

const linkIn = (line: string) =>
  Option.getOrThrow(Option.flatMap(String.match(/https?:\/\/\S+$/u)(line), Array.head));

const token = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{1,40}$/u));

it.effect.prop(
  "a printed sign-in mail is its recipient, its subject and its link on one line",
  [Schema.NonEmptyString, token],
  ([to, secret]) =>
    Effect.gen(function* () {
      const url = `${origin}/api/auth/magic-link/verify?token=${secret}&callbackURL=%2F`;
      const mail: Mail = signInMail(to, url);
      expect(printedLine(mail)).toBe(`mail to ${to} · Sign in to prddd · ${url}`);
      // The test runner gives `it.effect` its own console, so the print layer is given one to keep.
      const lines = yield* Ref.make(Array.empty<string>());
      const context = yield* Effect.context();
      const run = Effect.runSyncWith(context);
      const kept = Object.assign(Object.create(globalThis.console), {
        log: (line: string) => run(Ref.update(lines, Array.append(line))),
      });
      yield* Effect.gen(function* () {
        const mailer = yield* Mailer;
        yield* mailer.send(mail);
      }).pipe(Effect.provide(Mailer.print), Effect.provideService(Console.Console, kept));
      const printed = yield* Ref.get(lines);
      expect(printed).toEqual([printedLine(mail)]);
    }),
);

it.effect("a link is found whatever the case of its scheme", () =>
  Effect.sync(() => {
    const mail = {
      html: "",
      subject: "Invitation",
      text: "Accept: HTTP://localhost:4460/invite/x",
      to: "a@prddd.test",
    };
    expect(printedLine(mail)).toBe(
      "mail to a@prddd.test · Invitation · HTTP://localhost:4460/invite/x",
    );
  }),
);

it.effect("a message with no link prints its recipient and subject", () =>
  Effect.sync(() => {
    expect(
      printedLine({ html: "", subject: "Hello", text: "no link here", to: "a@prddd.test" }),
    ).toBe("mail to a@prddd.test · Hello");
  }),
);

it.effect("a local sign-in prints its link, which works once and sets a cookie http keeps", () =>
  Effect.gen(function* () {
    yield* migrate;
    const email = "member@prddd.test";
    const asked = yield* askForLink(email).pipe(printedDuring);
    expect(asked.result.status).toBe(200);
    const printed = Array.filter(asked.lines, String.startsWith(`mail to ${email} · `));
    expect(Array.length(printed)).toBe(1);
    const line = yield* Effect.fromOption(Array.head(printed));
    expect(line).toMatch(
      /^mail to member@prddd\.test · Sign in to prddd · http:\/\/localhost:4460\/api\/auth\/magic-link\/verify\?token=\S+$/u,
    );
    expect(mailSend).not.toHaveBeenCalled();

    const link = linkIn(line);
    const opened = yield* Effect.promise(() => web.handler(new Request(link)));
    expect(opened.status).toBe(302);
    const cookies = opened.headers.getSetCookie();
    const session = yield* Effect.fromOption(
      Array.findFirst(cookies, String.includes("session_token=")),
    );
    expect(String.startsWith("__Secure-")(session)).toBe(false);
    // The cookie is named for the stack's address, so a stack on another port keeps its own.
    expect(String.startsWith("prddd-localhost-4460.session_token=")(session)).toBe(true);
    expect(Array.some(String.split(session, ";"), (part) => String.trim(part) === "Secure")).toBe(
      false,
    );

    const me = yield* Effect.promise(() =>
      web.handler(
        new Request(`${origin}/api/me`, {
          headers: { cookie: Array.headNonEmpty(String.split(session, ";")) },
        }),
      ),
    );
    expect(me.status).toBe(200);
    const json = yield* Effect.promise(() => me.json());
    const body = yield* Schema.decodeUnknownEffect(Me)(json);
    expect(body.user.email).toBe(email);

    const again = yield* Effect.promise(() => web.handler(new Request(link)));
    expect(Array.some(again.headers.getSetCookie(), String.includes("session_token="))).toBe(false);
    expect(again.headers.get("location")).toContain("error=INVALID_TOKEN");
  }),
);

it.effect(
  "the session cookie is Secure on an https origin, and named for the address on an http one",
  () =>
    Effect.sync(() => {
      const callbacks = {
        checkInvitation: () => Promise.resolve(),
        membershipLimit: () => Promise.resolve(100),
        sendCloudflareLink: () => Promise.resolve(),
        sendSignInLink: () => Promise.resolve(),
        sessionCreated: () => Promise.resolve(),
        userCreated: () => Promise.resolve(),
      };
      const optionsFor = (url: string) =>
        authOptions(
          {
            billing: "off",
            origin: url,
            secret: Redacted.make("s"),
            socialProviders: {},
            ways: HashSet.empty(),
          },
          callbacks,
        ).advanced;
      expect(
        Array.map(
          [
            "https://prddd.com",
            "HTTPS://Prddd.com",
            "http://localhost:4460",
            "http://127.0.0.1:4461",
          ],
          optionsFor,
        ),
      ).toEqual([
        { useSecureCookies: true },
        { useSecureCookies: true },
        { useSecureCookies: false, cookiePrefix: "prddd-localhost-4460" },
        { useSecureCookies: false, cookiePrefix: "prddd-127.0.0.1-4461" },
      ]);
      expect(optionsFor("http://[::1]:4460")).toEqual({
        useSecureCookies: false,
        cookiePrefix: "prddd----1--4460",
      });
    }),
);

it.effect("the settings take the origin from PRDDD_ORIGIN and default it to the domain", () =>
  Effect.gen(function* () {
    const settingsOf = (bindingsOf: typeof local | typeof env) =>
      Effect.service(AccountSettings).pipe(
        Effect.provide(AccountSettings.layer),
        Effect.provideService(HostedEnv, bindingsOf),
      );
    expect((yield* settingsOf(local)).origin).toBe(origin);
    expect((yield* settingsOf(env)).origin).toBe("https://hosted.test");
  }),
);
