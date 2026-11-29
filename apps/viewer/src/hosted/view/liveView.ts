import type { Html } from "@effect/ui/html";
import { Option } from "effect";

import type { Message } from "../../message.ts";
import { documentOfRoute, savedByOf, savedByText } from "../live.ts";
import { Live } from "../liveModel.ts";
import type { HostedModel } from "../model.ts";
import type { HostedRoute } from "../route.ts";

/** What the screen says where a PRD was, once the room says the person can no longer open it. */
export const NO_ACCESS_TEXT = "You no longer have access to this PRD.";

/** Under the editor's bar: a revision someone else saved while the draft was open. The draft is not touched. */
export const savedByView = (h: Html.H<Message>, hosted: HostedModel) =>
  Option.getOrUndefined(
    Option.map(savedByOf(hosted), (revision) =>
      h.p.attr("role", "status").attr("data-saved-by", "").children(savedByText(revision)),
    ),
  );

/** The screen of a PRD the person lost access to; none for any other route. */
export const noAccessView = (h: Html.H<Message>, hosted: HostedModel, route: HostedRoute) =>
  Option.map(
    Option.filter(
      Option.flatMap(Option.liftPredicate(hosted.live, Live.guards.Revoked), ({ document }) =>
        Option.filter(documentOfRoute(route), (open) => open === document),
      ),
      () => true,
    ),
    () =>
      h.section
        .class("hosted-screen")
        .attr("data-screen", "no-access")
        .children(h.p.attr("role", "alert").children(NO_ACCESS_TEXT)),
  );
