import { Option, String, pipe } from "effect";

/** The kebab-case name of `title`, for the address and the file name: its letters and digits, in lowercase. */
export const slugOfTitle = (title: string): string =>
  pipe(
    title,
    String.toLowerCase,
    String.replaceAll(/[^a-z0-9]+/gu, "-"),
    String.replaceAll(/^-|-$/gu, ""),
    Option.liftPredicate(String.isNonEmpty),
    Option.getOrElse(() => "prd"),
  );
