import { Option, Schema } from "effect";

const email = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/iu;
const webAddress = /^https:\/\/[^\s\\]+$/iu;

/** The support destination shared by the hosted client and the static docs. */
export const supportHref = (value: string): Option.Option<string> => {
  if (email.test(value)) return Option.some(`mailto:${value}`);
  return httpsHref(value);
};

/** A public, credential-free HTTPS URL. Reject ambiguous browser URL repairs. */
export const httpsHref = (value: string): Option.Option<string> => {
  if (!webAddress.test(value) || /\p{Cc}/u.test(value)) return Option.none();
  return Schema.decodeOption(Schema.URLFromString)(value).pipe(
    Option.filter((url) => url.protocol === "https:" && url.username === "" && url.password === ""),
    Option.map((url) => url.href),
  );
};
