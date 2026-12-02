import { HtmlScene } from "@effect/ui/html/testing";
import { it } from "@effect/vitest";
import { Effect } from "effect";

import { Viewer } from "../../src/app.ts";
import { LoadMe } from "../../src/hosted/update.ts";
import { byRole, data, viewerProps } from "../fixtures.ts";
import { inHostedBuild, signedOut } from "./support.ts";

// The local sign-in screen (spec.hosted-launch.local-development.sign-in-and-seed-data): with no
// `apps/hosted/.env.local`, `PRDDD_AUTH` is `email` and the Worker reports that one way.

it.effect(
  "with email as the only way in, the screen has the email field and no provider button",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, signedOut(["email"]));
        s.expect(data("way", "email")).toExist();
        s.expect(data("way", "github")).toBeAbsent();
        s.expect(data("way", "google")).toBeAbsent();
        s.expect(byRole("textbox")).toHaveCount(1);
        s.expect(byRole("button")).toHaveCount(1);
      }),
    ),
);

it.effect(
  "with GitHub and Google turned on from the env file, the screen offers both beside email",
  () =>
    inHostedBuild(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(Viewer, viewerProps);
        s.resolve(LoadMe, signedOut(["github", "google", "email"]));
        s.expect(data("way", "github")).toExist();
        s.expect(data("way", "google")).toExist();
        s.expect(data("way", "email")).toExist();
      }),
    ),
);
