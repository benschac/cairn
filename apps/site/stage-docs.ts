import { cp, mkdir, rename, rm, mkdtemp } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Vite serves the viewer's public directory in the demo build. Replace only the generated docs. */
const viewerPublic = new URL("../viewer/public/", import.meta.url);
const source = new URL("../docs/dist/", import.meta.url);
const target = new URL("docs", viewerPublic);
await mkdir(viewerPublic, { recursive: true });
const staging = await mkdtemp(fileURLToPath(new URL(".stage-docs-", viewerPublic)));
try {
  await cp(source, staging, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await rename(staging, target);
} finally {
  await rm(staging, { recursive: true, force: true });
}
