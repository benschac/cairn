import { Record } from "effect";

// The fixture Worker of `declaration.test.ts`: it answers with the names of its bindings.
export default {
  fetch: (_request: Request, env: Record.ReadonlyRecord<string, unknown>): Response =>
    Response.json(Record.keys(env)),
};
