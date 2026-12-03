import { Effect, FileSystem, Layer, Option, Schema, Sink, Struct } from "effect";
import type { PlatformError } from "effect/PlatformError";

/** `prd watch` tried to write: it only reads, so this is a bug in the command, never a failure to report. */
export class WriteRefused extends Schema.TaggedError<
  WriteRefused,
  { readonly brand: unique symbol }
>()("WriteRefused", { operation: Schema.String, path: Schema.String }) {
  override get message() {
    return `prd watch is read-only and refused to ${this.operation} ${this.path}`;
  }
}

const refuse = (operation: string) => (path: string) =>
  Effect.die(new WriteRefused({ operation, path }));

/** A write that makes something new has no path yet. */
const refuseMaking = (what: string) => () =>
  Effect.die(new WriteRefused({ operation: "make", path: what }));

/**
 * A handle opened for reading, whose writing methods refuse the same way. Each member is named:
 * a handle keeps its methods on its prototype, which copying its own properties would leave behind.
 */
const readOnlyFile = <R>(opened: Effect.Effect<FileSystem.File, PlatformError, R>, path: string) =>
  Effect.map(opened, (file): FileSystem.File => ({
    [FileSystem.FileTypeId]: FileSystem.FileTypeId,
    read: (buffer, options) => file.read(buffer, options),
    readAlloc: (size, options) => file.readAlloc(size, options),
    seek: (offset, from) => file.seek(offset, from),
    stat: Effect.suspend(() => file.stat),
    sync: Effect.suspend(() => file.sync),
    truncate: () => Effect.die(new WriteRefused({ operation: "truncate", path })),
    write: () => Effect.die(new WriteRefused({ operation: "write", path })),
    writeAll: () => Effect.die(new WriteRefused({ operation: "write", path })),
  }));

/**
 * The same `FileSystem` with every write turned into a defect: a failure to write is not something
 * the view can recover from, and a run that reaches one has a bug. Reading, listing, watching and
 * opening for reading go through to `fs`.
 */
export const readOnly = (fs: FileSystem.FileSystem): FileSystem.FileSystem =>
  Struct.assign(fs, {
    chmod: refuse("chmod"),
    chown: refuse("chown"),
    copy: refuse("copy"),
    copyFile: refuse("copy"),
    link: refuse("link"),
    makeDirectory: refuse("make a directory at"),
    makeTempDirectory: refuseMaking("a temporary directory"),
    makeTempDirectoryScoped: refuseMaking("a temporary directory"),
    makeTempFile: refuseMaking("a temporary file"),
    makeTempFileScoped: refuseMaking("a temporary file"),
    open: (path: string, options?: Parameters<FileSystem.FileSystem["open"]>[1]) =>
      Option.match(
        Option.flatMapNullishOr(Option.fromNullishOr(options), (each) => each.flag),
        {
          onNone: () => readOnlyFile(fs.open(path, options), path),
          onSome: (flag) =>
            flag === "r"
              ? readOnlyFile(fs.open(path, options), path)
              : Effect.die(new WriteRefused({ operation: "open for writing", path })),
        },
      ),
    remove: refuse("remove"),
    rename: refuse("rename"),
    sink: (path: string) => Sink.die(new WriteRefused({ operation: "write", path })),
    symlink: refuse("symlink"),
    truncate: refuse("truncate"),
    utimes: refuse("change the times of"),
    writeFile: refuse("write"),
    writeFileString: refuse("write"),
  });

/** The `FileSystem` the command provides: the one it was given, read-only. */
export const ReadOnlyFileSystem: Layer.Layer<FileSystem.FileSystem, never, FileSystem.FileSystem> =
  Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return readOnly(fs);
    }),
  );
