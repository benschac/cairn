import { cp, mkdir, rename, rm, mkdtemp } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Stage the demo before Vite builds it. For self-hosting, stage into its finished asset bundle. */
const viewerDirectory = new URL(
  process.argv.includes("--hosted") ? "../viewer/dist-hosted/" : "../viewer/public/",
  import.meta.url,
);
const source = new URL("../docs/dist/", import.meta.url);
const target = new URL("docs", viewerDirectory);
await mkdir(viewerDirectory, { recursive: true });
const staging = await mkdtemp(fileURLToPath(new URL(".stage-docs-", viewerDirectory)));
try {
  await cp(source, staging, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await rename(staging, target);
} finally {
  await rm(staging, { recursive: true, force: true });
}
