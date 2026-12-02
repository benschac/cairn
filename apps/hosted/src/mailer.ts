import { Array, Console, Context, Effect, Layer, Match, Option, Ref, Schema, String } from "effect";

import { decodeDeployment } from "./config.ts";
import { HostedEnv } from "./env.ts";

/** One email: a single recipient, a subject, and a plain-text body with an HTML copy. */
export const Mail = Schema.Struct({
  html: Schema.String,
  subject: Schema.NonEmptyString,
  text: Schema.String,
  to: Schema.NonEmptyString,
});
export type Mail = typeof Mail.Type;

/** The mail service refused or could not take a message. */
export class MailFailed extends Schema.TaggedError<MailFailed, { readonly brand: unique symbol }>()(
  "MailFailed",
  { message: Schema.String, cause: Schema.Defect() },
) {}

/** The first link in a message's text, none when it holds no link. */
const firstLink = (text: string) =>
  Option.flatMap(String.match(/https?:\/\/[^\s"<>]+/iu)(text), Array.head);

/**
 * The line a printed message becomes: its recipient, its subject and the first link in its body,
 * with no link when it has none.
 */
export const printedLine = (mail: Mail) =>
  Array.join(
    Array.appendAll(
      [`mail to ${mail.to}`, mail.subject],
      Option.match(firstLink(mail.text), { onNone: () => [], onSome: Array.of }),
    ),
    " · ",
  );

/**
 * Sends the service's email: sign-in links and invitations. The live layer sends through
 * Cloudflare Email Service, the `MAIL` binding, from the `mail.` subdomain of `PRDDD_DOMAIN`. If that
 * service cannot deliver to an address, a transactional email provider takes its place behind this
 * same service. With `PRDDD_MAIL: "print"` (a local run) the print layer takes its place.
 */
export class Mailer extends Context.Service<
  Mailer,
  { readonly send: (mail: Mail) => Effect.Effect<void, MailFailed> }
>()("@prddd/hosted/Mailer") {
  static readonly live = Layer.effect(
    Mailer,
    Effect.gen(function* () {
      const env = yield* HostedEnv;
      const from = { email: `sign-in@mail.${env.PRDDD_DOMAIN}`, name: "prddd" };
      return Mailer.of({
        send: (mail) =>
          Effect.tryPromise({
            try: () =>
              env.MAIL.send({
                from,
                html: mail.html,
                subject: mail.subject,
                text: mail.text,
                to: mail.to,
              }),
            catch: (cause) =>
              new MailFailed({ message: `Could not send mail to ${mail.to}.`, cause }),
          }).pipe(Effect.asVoid),
      });
    }),
  );

  /** Sends nothing and never calls the `MAIL` binding: logs one line per message, see `printedLine`. */
  static readonly print = Layer.succeed(
    Mailer,
    Mailer.of({ send: (mail) => Console.log(printedLine(mail)) }),
  );

  /** The layer `PRDDD_MAIL` picks: `send` is the live one, `print` prints. */
  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const bindings = yield* HostedEnv;
      const { mail } = yield* decodeDeployment(bindings);
      return Match.value(mail).pipe(
        Match.when("print", () => Mailer.print),
        Match.when("send", () => Mailer.live),
        Match.exhaustive,
      );
    }),
  );

  /** Keeps each message in `outbox`, oldest first, instead of sending it. */
  static readonly test = (outbox: Ref.Ref<ReadonlyArray<Mail>>) =>
    Layer.succeed(Mailer, Mailer.of({ send: (mail) => Ref.update(outbox, Array.append(mail)) }));
}
