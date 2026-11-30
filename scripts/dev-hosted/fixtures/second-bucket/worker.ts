import { Record } from "effect";

// The fixture Worker of `declaration.test.ts`: it answers with the names of its bindings and the
// value of its one setting.
export default {
  fetch: (_request: Request, env: Record.ReadonlyRecord<string, unknown>): Response =>
    Response.json({ bindings: Record.keys(env), setting: env["SETTING"] }),
};
