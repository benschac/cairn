// A stack with one Worker and two buckets, for `declaration.test.ts`: the local runner starts it
// knowing nothing of either bucket. It is never deployed, so its state is always local.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const Fixture = Cloudflare.Worker("Fixture", {
  // Absolute: the runner starts `alchemy dev` in the data directory, not here.
  main: `${import.meta.dirname}/worker.ts`,
  // No later than the newest date the installed workerd supports.
  compatibility: { date: "2026-11-01" },
  // The runner's `PORT_VARIABLE`. A taken port fails the run instead of moving the Worker.
  dev: { port: Config.Number("PRDDD_DEV_PORT"), strictPort: true },
  env: {
    FIRST: Cloudflare.R2.Bucket("First"),
    SECOND: Cloudflare.R2.Bucket("Second"),
    // A setting the test leaves out of the environment and writes to a `.env` the runner ignores.
    SETTING: Config.String("FIXTURE_SETTING").pipe(Config.withDefault("unset")),
  },
});

export default Alchemy.Stack(
  "SecondBucket",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* Fixture;
    return { url: worker.url };
  }),
);
