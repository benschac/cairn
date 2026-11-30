import { Flag } from "effect/cli";

/** Effect's HelpDoc exposes the description but omits the flag's default. Keep both in sync. */
export const withDocumentedDefault =
  <A extends boolean | string>(value: A, description: string) =>
  <B>(flag: Flag.Flag<B>) =>
    flag.pipe(Flag.withDefault(value), Flag.withDescription(`${description} (default: ${value})`));
