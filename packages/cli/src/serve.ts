import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import {
  Array,
  Config,
  Context,
  Effect,
  ErrorReporter,
  FileSystem,
  Layer,
  Path,
  Scope,
  Schema,
  String,
} from "effect";
import { Command } from "effect/cli";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { ApiRoutes, Repository } from "./api.ts";
import { layer as gitLayer } from "./git-live.ts";
import { MainCheckout } from "./main-checkout.ts";
import { PresenceRoute, Room } from "./presence.ts";
import { TraceStore } from "./trace-store.ts";

const localPort = Config.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65535 })),
  "CAIRN_PRESENCE_PORT",
).pipe(Config.withDefault(4310));
const port = Config.Port("CAIRN_PRESENCE_PORT").pipe(Config.withDefault(4310));

/** The directory of the built viewer, the local source (`vite build --mode serve`, the viewer's `build` script). A directory other than `apps/viewer/dist` lets a test serve a temporary one. */
export class ViewerDirectory extends Context.Service<
  ViewerDirectory,
  { readonly directory: string }
>()("@prddd/cli/ViewerDirectory") {
  /** The viewer's build output in this repository. */
  static readonly built = Layer.effect(
    ViewerDirectory,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const directory = yield* path.fromFileUrl(
        new URL("../../../apps/viewer/dist/", import.meta.url),
      );
      return ViewerDirectory.of({ directory });
    }),
  );

  /** The viewer's files in `directory`. */
  static readonly at = (directory: string) =>
    Layer.succeed(ViewerDirectory, ViewerDirectory.of({ directory }));
}

/** Prefixes that belong to the server's own routes: an unknown path under one is a 404, not the viewer. */
const SERVER_PREFIXES = ["/api/", "/presence/"];

/**
 * `GET /*`: the file of the built viewer at the path, or `index.html` for any other path so a
 * client-side route survives a reload. A path that leaves the directory gets `index.html` too.
 */
export const ViewerRoutes = HttpRouter.add("GET", "/*", (request) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { directory } = yield* ViewerDirectory;
    const { pathname } = new URL(request.url, "http://localhost");
    if (Array.some(SERVER_PREFIXES, (prefix) => String.startsWith(prefix)(pathname))) {
      return HttpServerResponse.empty({ status: 404 });
    }
    const requested = path.join(directory, path.normalize(pathname));
    const isFile = yield* fs.stat(requested).pipe(
      Effect.map((info) => info.type === "File"),
      Effect.orElseSucceed(() => false),
    );
    return yield* HttpServerResponse.file(isFile ? requested : path.join(directory, "index.html"));
  }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 404 }))),
);

/**
 * Logs each failure a route did not owe, a `500` or a defect, as an error with its cause. A failure
 * the route owes, such as a SHA git does not have, sets `ErrorReporter.ignore` and is not reported.
 * The server calls the reporter outside any fiber, so it logs with the services of the layer that
 * built it, without that layer's `Scope`.
 */
export const ReportedFailures = ErrorReporter.layer([
  Effect.map(Effect.context<Scope.Scope>(), (context) => {
    const log = Effect.runSyncWith(Context.omit(Scope.Scope)(context));
    return ErrorReporter.make(({ cause }) => log(Effect.logError("A route failed", cause)));
  }),
]);

/** Every route: presence, the API and the viewer. */
export const Routes = Layer.mergeAll(PresenceRoute, ApiRoutes, ViewerRoutes);

/** The server on `CAIRN_PRESENCE_PORT` (default 4310), serving the built viewer. */
export const serverFor = (directory = ".", loopback = false) =>
  HttpRouter.serve(Routes).pipe(
    Layer.provide(Room.layer),
    Layer.provide(Repository.layer(directory)),
    Layer.provide(TraceStore.layer),
    Layer.provide(Layer.merge(gitLayer(directory), MainCheckout.layer(directory))),
    Layer.provide(ViewerDirectory.built),
    Layer.provide(ReportedFailures),
    Layer.provideMerge(
      NodeHttpServer.layerConfig(
        createServer,
        loopback ? { port: localPort, host: Config.succeed("127.0.0.1") } : { port },
      ),
    ),
  );

export const server = serverFor();

/** `prd serve`: runs until interrupted. */
export const serveCommand = Command.make("serve", {}, () => Layer.launch(server)).pipe(
  Command.withDescription("Serve the viewer, the trace API and presence"),
);
