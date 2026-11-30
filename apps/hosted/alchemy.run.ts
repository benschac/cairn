import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import { State } from "alchemy/State";
import * as Schema from "effect/Schema";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { join } from "node:path";
import { decodePlans } from "./src/plans.ts";
import {
  StageName,
  Domain,
  decodeDeployment,
  originFor,
  presentSecret,
  resourceNameFor,
} from "./src/config.ts";
import * as Redacted from "effect/Redacted";

import type { PrdRoom } from "./src/room/room.ts";

import { viewerAssets } from "./src/viewer-assets.ts";

// `alchemy dev` starts this file in a child process of its own, in the directory the local runner
// chose for its data, so every path below is absolute (the runner's header says why).
const here = import.meta.dirname;

/**
 * Whether this run is `alchemy dev`, which sets `ALCHEMY_DEV=true` on the process that loads this
 * file (`alchemy`'s `ALCHEMY_DEV`). `deploy` and `plan` leave it unset. It is read through Config,
 * after Alchemy has set it and before the first resource is built, so it picks the state store and
 * the compatibility date below.
 */
const local = Alchemy.ALCHEMY_DEV;

/** The newest compatibility date the workerd that `alchemy dev` bundles supports. */
const LOCAL_COMPATIBILITY_DATE = "2026-11-01";
const DEPLOY_COMPATIBILITY_DATE = "2026-11-20";

const configuredStage = Config.option(Config.schema(StageName, "PRDDD_STAGE"));
const stage = Effect.gen(function* () {
  const active = yield* Alchemy.Stage;
  const explicit = yield* configuredStage;
  if (Option.isSome(explicit) && explicit.value !== active)
    return yield* Config.fail(
      new ConfigProvider.SourceError({ message: "PRDDD_STAGE must match the Alchemy --stage." }),
    );
  return active;
});

// Read only this resource's name. An existing stage may have Alchemy-generated names.
const resourceName = (fqn: string, suffix: string) =>
  Effect.gen(function* () {
    const store = yield* yield* State;
    const currentStage = yield* stage;
    const previous = yield* store.get({ stack: "CairnHosted", stage: currentStage, fqn });
    if (previous?.kind === "action")
      return yield* Config.fail(
        new ConfigProvider.SourceError({ message: `Expected a resource at ${fqn}.` }),
      );
    const name: unknown = previous?.props?.name;
    if (name !== undefined && !Schema.is(Schema.String)(name))
      return yield* Config.fail(
        new ConfigProvider.SourceError({ message: `Invalid stored name for ${fqn}.` }),
      );
    const explicit = yield* configuredStage;
    return resourceNameFor(
      explicit,
      suffix,
      previous === undefined ? Option.none() : Option.some(name),
    );
  });

// Every deploy applies the migrations it has not applied yet, in the order of their numeric prefix.
export const Database = Cloudflare.D1.Database("Database", {
  name: resourceName("Database", "database"),
  migrations: join(here, "src/d1/migrations"),
});

// Revision bodies over 512 KiB, reached only through a document's room (see spec.hosted-launch.room).
export const Blobs = Cloudflare.R2.Bucket("Blobs", { name: resourceName("Blobs", "blobs") });

// Sign-in links and invitations. The sender's address is set by the deployment's domain.
export const Mail = Cloudflare.Email.SendEmail("Mail");

/** A secret the deployment may leave unset: empty is unset, and a way in that needs it stays off. */
const optionalSecret = (name: string) =>
  Config.Redacted(name).pipe(Config.withDefault(Redacted.make("")));

const plansBinding = Config.String("PLANS").pipe(Config.withDefault(""));
const domainSetting = Config.schema(Domain, "PRDDD_DOMAIN");
/** The origin the settings name, when they name one: an empty value is unset. */
const configuredOrigin = Config.option(Config.NonEmptyString("PRDDD_ORIGIN"));
const publicBindings = {
  PRDDD_STAGE: stage,
  PRDDD_DOMAIN: domainSetting,
  PRDDD_ORIGIN: Effect.gen(function* () {
    const domain = yield* domainSetting;
    const explicit = yield* configuredOrigin;
    return originFor(domain, explicit);
  }),
  PRDDD_MAIL: Config.String("PRDDD_MAIL").pipe(Config.withDefault("send")),
  PRDDD_PAYMENTS: Config.String("PRDDD_PAYMENTS").pipe(Config.withDefault("stripe")),
  PRDDD_AUTH: Config.String("PRDDD_AUTH").pipe(Config.withDefault("github,google,email")),
  PRDDD_BILLING: Config.String("PRDDD_BILLING").pipe(Config.withDefault("managed")),
  PRDDD_SOCIAL_IMAGE: Config.String("PRDDD_SOCIAL_IMAGE"),
  PRDDD_SUPPORT: Config.String("PRDDD_SUPPORT").pipe(
    Config.withDefault("https://github.com/benschac/prddd/issues"),
  ),
};

const secrets = {
  OPERATOR_TOKEN: Config.Redacted("OPERATOR_TOKEN"),
  STRIPE_SECRET_KEY: optionalSecret("STRIPE_SECRET_KEY"),
  STRIPE_WEBHOOK_SECRET: optionalSecret("STRIPE_WEBHOOK_SECRET"),
  GITHUB_CLIENT_ID: optionalSecret("GITHUB_CLIENT_ID"),
  GITHUB_CLIENT_SECRET: optionalSecret("GITHUB_CLIENT_SECRET"),
  GOOGLE_CLIENT_ID: optionalSecret("GOOGLE_CLIENT_ID"),
  GOOGLE_CLIENT_SECRET: optionalSecret("GOOGLE_CLIENT_SECRET"),
};

/** The secret that signs sessions: under `alchemy dev` the one `AUTH_SECRET` names, else a random one. */
const authSecret = Effect.gen(function* () {
  const dev = yield* local;
  const configured = yield* optionalSecret("AUTH_SECRET");
  // Only a local run takes the secret it is given: a deployment keeps the random one, whatever
  // `AUTH_SECRET` holds. A blank value is unset, as `AccountSettings` reads it.
  if (dev && presentSecret(Redacted.value(configured))) return Output.literal(configured);
  return yield* Alchemy.makeRandom("AuthSecret");
});

/** One Worker for every workspace. `src/worker.ts` exports its `fetch` and `scheduled` handlers. */
export const Hosted = Cloudflare.Worker("Hosted", {
  name: resourceName("Hosted", "hosted"),
  domain: publicBindings.PRDDD_DOMAIN,
  main: join(here, "src/worker.ts"),
  compatibility: {
    flags: ["nodejs_compat"],
    date: local.pipe(
      Config.map((dev) => (dev ? LOCAL_COMPATIBILITY_DATE : DEPLOY_COMPATIBILITY_DATE)),
    ),
  },
  // Only `alchemy dev` reads this: the local runner passes the port in `PRDDD_DEV_PORT`, and a taken
  // port fails the run instead of moving the Worker. A deploy sets no such variable.
  dev: { port: Config.Number("PRDDD_DEV_PORT").pipe(Config.withDefault(1337)), strictPort: true },
  // Retries the room calls of a revocation that failed (see spec.hosted-launch.room).
  crons: ["* * * * *"],
  // The hosted viewer's build (`pnpm --filter @prddd/viewer run build:hosted`, which `deploy` runs first).
  assets: {
    directory: join(here, "../viewer/dist-hosted"),
    notFoundHandling: viewerAssets.notFoundHandling,
    runWorkerFirst: viewerAssets.runWorkerFirst,
  },
  env: {
    DB: Database,
    BLOBS: Blobs,
    // One `PrdRoom` per document, addressed by `idFromName(documentId)`, each with its own SQLite
    // (the class is exported by `src/worker.ts`).
    ROOMS: Cloudflare.DurableObject<PrdRoom>("PrdRoom"),
    MAIL: Mail,
    ...publicBindings,
    ...secrets,
    // The plans' limits as JSON (see spec.hosted-launch.entitlements); managed billing needs them.
    PLANS: plansBinding,
    // Signs Better Auth's session cookies: made once, kept across deploys. A local run sets its own.
    AUTH_SECRET: authSecret,
  },
});

/** The bindings the Worker receives, derived from the declaration above so the two cannot drift. */
export type WorkerEnv = Cloudflare.InferEnv<typeof Hosted> & {
  /** The assets binding, which `InferEnv` leaves out: it reads the `env` declaration only. */
  readonly ASSETS: Fetcher;
};

export default Alchemy.Stack(
  "CairnHosted",
  {
    providers: Cloudflare.providers(),
    // `Cloudflare.state()` keeps state in a Worker on Cloudflare and needs a credential, which a
    // local run has none of: it keeps its state in a file under its data directory.
    state: Layer.unwrap(
      local.pipe(
        Effect.map((dev) => (dev ? Alchemy.localState() : Cloudflare.state())),
        Effect.orDie,
      ),
    ),
  },
  Effect.gen(function* () {
    const values = yield* Effect.all(publicBindings);
    const credentials = yield* Effect.all(secrets);
    const dev = yield* local;
    const signing = yield* optionalSecret("AUTH_SECRET");
    yield* decodeDeployment(
      {
        ...values,
        AUTH_SECRET: Redacted.value(signing),
        OPERATOR_TOKEN: Redacted.value(credentials.OPERATOR_TOKEN),
        STRIPE_SECRET_KEY: Redacted.value(credentials.STRIPE_SECRET_KEY),
        STRIPE_WEBHOOK_SECRET: Redacted.value(credentials.STRIPE_WEBHOOK_SECRET),
        GITHUB_CLIENT_ID: Redacted.value(credentials.GITHUB_CLIENT_ID),
        GITHUB_CLIENT_SECRET: Redacted.value(credentials.GITHUB_CLIENT_SECRET),
        GOOGLE_CLIENT_ID: Redacted.value(credentials.GOOGLE_CLIENT_ID),
        GOOGLE_CLIENT_SECRET: Redacted.value(credentials.GOOGLE_CLIENT_SECRET),
      },
      { dev },
    ).pipe(
      Effect.mapError(
        (error) =>
          new Config.ConfigError(new ConfigProvider.SourceError({ message: error.message })),
      ),
    );
    if (values.PRDDD_BILLING === "managed") {
      const raw = yield* plansBinding;
      yield* decodePlans(raw).pipe(
        Effect.mapError(
          (error) =>
            new Config.ConfigError(new ConfigProvider.SourceError({ message: error.message })),
        ),
      );
    }
    const worker = yield* Hosted;
    return { url: worker.url };
  }),
);
