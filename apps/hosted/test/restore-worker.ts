import { PrdRoom, type RoomEnv } from "../src/room/room.ts";
export { default, PrdRoom } from "../src/worker.ts";

declare global {
  namespace Cloudflare {
    interface Env {
      DRILL_SOURCE: D1Database;
      DRILL_TARGET: D1Database;
      DRILL_ROOMS: DurableObjectNamespace<PrdRoom>;
      DRILL_BLOBS: R2Bucket;
    }
  }
}

/** The destination in the restore drill has independent D1, room and blob storage. */
export class DrillRoom extends PrdRoom {
  constructor(ctx: DurableObjectState, bindings: Cloudflare.Env) {
    const env: RoomEnv = {
      DB: bindings.DRILL_TARGET,
      BLOBS: bindings.DRILL_BLOBS,
      ROOMS: bindings.DRILL_ROOMS,
    };
    super(ctx, env);
  }
}
