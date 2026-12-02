import type { Trace } from "@prddd/contract";
import type { Html } from "@effect/ui/html";
import { Array, String } from "effect";

import { switchView } from "../effect-ui/controls.ts";
import { styleText } from "../effect-ui/attributes.ts";
import { svgFor } from "../effect-ui/svg.ts";
import { Message } from "../message.ts";
import type { Layout, Model } from "../model.ts";
import { resolvedNotesSwitchView } from "./noteView.ts";
import { searchView } from "./searchView.ts";

const svg = svgFor<Message>();

/** One stone of the logo: an ellipse, more opaque the lower it sits. */
const stoneView = (cy: string, rx: string, ry: string, opacity: string) =>
  svg.ellipse
    .attr("cx", "11")
    .attr("cy", cy)
    .attr("rx", rx)
    .attr("ry", ry)
    .attr("fill", "currentColor")
    .attr("opacity", opacity);

/** Four stones stacked, in the text's colour. */
const prdddLogoView = () =>
  svg.svg
    .attr("width", "20")
    .attr("height", "20")
    .attr("viewBox", "0 0 22 22")
    .attr("aria-hidden", "true")
    .children(
      stoneView("18", "9", "3.2", "0.9"),
      stoneView("12.2", "6.5", "2.8", "0.7"),
      stoneView("7.2", "4.2", "2.3", "0.5"),
      stoneView("3.4", "2.2", "1.5", "0.35"),
    );

/** The logo and the name, which open every bar the viewer draws. */
export const brandView = (h: Html.H<Message>) =>
  h.span
    .class("topbar-brand")
    .children(
      prdddLogoView(),
      h.h1.attr("style", styleText({ "font-size": "var(--t-xl)", margin: "0" })).children("prddd"),
    );

const LAYOUTS: ReadonlyArray<{ readonly layout: Layout; readonly label: string }> = [
  { label: "Reader", layout: "reader" },
  { label: "Ledger", layout: "ledger" },
];

/**
 * The Reader / Ledger switch and the way to the stacks. The two views of a section are one group;
 * "View stacks" is its own button, pressed while the stacks show.
 */
const layoutControlsView = (h: Html.H<Message>, layout: Layout) => [
  h.div
    .class("seg")
    .attr("role", "group")
    .attr("aria-label", "View")
    .attr("data-layout-switch", "")
    .children(
      Array.map(LAYOUTS, (option) =>
        h.button
          .attr("type", "button")
          .attr("data-layout-button", option.layout)
          .attr("aria-pressed", `${option.layout === layout}`)
          .on("click", Message.ClickedLayout({ layout: option.layout }))
          .children(option.label),
      ),
    ),
  h.button
    .attr("type", "button")
    .class("btn")
    .attr("data-view-stacks", "topbar")
    .attr("aria-pressed", `${layout === "stacks"}`)
    .on("click", Message.ClickedLayout({ layout: "stacks" }))
    .children("View stacks"),
];

/**
 * The bar over the plan screen: the logo and name, the feature the trace plans, the search, the
 * Reader / Ledger switch and View stacks, the models switch while the stacks show, notes,
 * and presence where the build has a presence server.
 */
export const topBarView = (h: Html.H<Message>, trace: Trace, model: Model, presence: string) =>
  h.header
    .class("topbar")
    .attr("data-topbar", "")
    .attr("style", styleText({ position: "relative", "z-index": "10" }))
    .children(
      brandView(h),
      h.span.attr("data-feature", "").children(trace.feature),
      searchView(h, model.search),
      layoutControlsView(h, model.layout),
      model.layout === "stacks" &&
        switchView(h, {
          id: "models-switch",
          isChecked: model.isShowingModels,
          label: "Models and reasoning",
          onToggle: () => Message.ClickedModelsSwitch(),
        }),
      // Only a trace with notes has any to show.
      Array.isReadonlyArrayNonEmpty(trace.notes) &&
        resolvedNotesSwitchView(h, model.isShowingResolvedNotes),
      String.isNonEmpty(presence) ? h.p.attr("role", "status").children(presence) : null,
    );
