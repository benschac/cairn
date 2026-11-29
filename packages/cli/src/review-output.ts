import { Array, Console, Effect, MutableList, Struct } from "effect";

/** Keep index warnings and the CLI's stderr planner timings off the line where the user types. */
export const reviewOutput = (automatic: boolean) =>
  Console.consoleWith((terminal) =>
    Effect.sync(() => {
      if (automatic) return { console: terminal, resume: Effect.void };
      const pending = MutableList.make<() => void>();
      let reviewing = true;
      const write =
        (method: "log" | "error") =>
        (...args: ReadonlyArray<unknown>) => {
          if (reviewing) MutableList.append(pending, () => terminal[method](...args));
          else terminal[method](...args);
        };
      return {
        console: Struct.assign(terminal, { log: write("log"), error: write("error") }),
        resume: Effect.sync(() => {
          reviewing = false;
          Array.forEach(MutableList.takeAll(pending), (print) => print());
        }),
      };
    }),
  );
