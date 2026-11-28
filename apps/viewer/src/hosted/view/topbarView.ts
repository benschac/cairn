import type { Html } from "@effect/ui/html";

import type { Message } from "../../message.ts";
import { brandView } from "../../view/topBarView.ts";
import { Account, type HostedModel } from "../model.ts";
import { switcherView } from "./switcherView.ts";

/**
 * The hosted build's top bar: the logo and name, and for a signed-in person the workspace
 * switcher and their name. The reader's top bar, with its search and models switch, is the
 * reader's own.
 */
export const topbarView = (h: Html.H<Message>, hosted: HostedModel) =>
  h.header
    .class("topbar")
    .attr("data-topbar", "")
    .children(
      brandView(h),
      Account.match(hosted.account, {
        Checking: () => null,
        Failed: () => null,
        SignedIn: ({ me, switcher }) => [
          switcherView(h, me, hosted.maybeRoute, switcher),
          h.span.class("topbar-user").attr("data-user", "").children(me.user.name),
        ],
        SignedOut: () => null,
      }),
    );
