import { HtmlKeyboard, HtmlSubscription } from "@effect/ui/html";
import { Option, String } from "effect";

import { Message } from "../message.ts";

/** Whether this page runs on macOS, which opens the menu with ⌘K and not Ctrl+K. */
const isMacOf = (platform: string): boolean => String.includes("mac")(String.toLowerCase(platform));

/** What the platform names that a page might expose: `navigator.userAgentData`, else `navigator.platform`. */
interface PlatformSource {
  readonly platform?: string | undefined;
  readonly userAgentData?: { readonly platform?: string | undefined } | undefined;
}

const platformOf = (source: PlatformSource | undefined): string =>
  Option.getOrElse(
    Option.orElse(Option.fromNullishOr(source?.userAgentData?.platform), () =>
      Option.fromNullishOr(source?.platform),
    ),
    () => "",
  );

/** Whether this page is on macOS, read once. A host with no `navigator` is not a Mac. */
export const IS_MAC: boolean = isMacOf(platformOf(globalThis.navigator));

/** The ID of the element that has focus now, if it has one; none where there is no page. */
const focusedId = (): Option.Option<string> =>
  Option.filter(Option.fromNullishOr(globalThis.document?.activeElement?.id), String.isNonEmpty);

/**
 * The key that opens and closes the menu: ⌘K on macOS, Ctrl+K elsewhere, from anywhere, even a
 * text field; and `/`, which the table leaves to the page while a text field has focus.
 */
export const menuShortcuts = (isMac: boolean) =>
  HtmlKeyboard.shortcuts([
    { key: "k", message: "toggle", meta: isMac, ctrl: !isMac, whileTyping: true },
    { key: "/", message: "toggle" },
  ]);

/**
 * Listens to the keys that open and close the menu, before any element sees them, so a text
 * field's own handler cannot hide them. A key the menu takes is kept from the browser.
 */
export const menuKeysSubscription = (isMac: boolean) =>
  HtmlSubscription.onDocument(
    "keydown",
    (payload) =>
      menuShortcuts(isMac)(payload) === undefined
        ? undefined
        : Message.PressedMenuShortcut({ maybeReturnFocus: focusedId() }),
    { capture: true, preventDefault: true },
  );

/** The menu's keys, for the platform this page runs on. */
export const menuKeys = menuKeysSubscription(IS_MAC);
