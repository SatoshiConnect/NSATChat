/**
 * Tiny Vite plugin (no dependencies) that writes dist/sw.js from pwa/sw.js
 * on `vite build`, filling in:
 *   - a version derived from the build output (new deploy => new cache), and
 *   - the precache list (app shell, icons, and the core chat route).
 * It does nothing in `vite` dev, so development never runs a service worker.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_SHELL = [
  "/index.html",
  "/offline.html",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/pwa-192.png",
  "/pwa-512.png",
  "/pwa-badge-96.png",
  "/apple-touch-icon.png",
];

// Keep the app shell and saved recent conversations usable after an update.
// Other panels are cached when first opened by the service worker's runtime
// asset handler, instead of delaying every install for features not yet used.
const OFFLINE_CORE_CHUNKS = ["HomePanel", "ChatListPanel", "MobileChatsPanel", "Conversation"];

export function selectPrecacheFiles(bundle) {
  const chunks = Object.values(bundle).filter((item) => item.type === "chunk");
  const chunksByFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const chunksByName = new Map(chunks.map((chunk) => [chunk.name, chunk]));
  const files = new Set(PUBLIC_SHELL);
  const visited = new Set();

  function includeChunk(chunk) {
    if (!chunk || visited.has(chunk.fileName)) return;
    visited.add(chunk.fileName);
    files.add(`/${chunk.fileName}`);
    for (const css of chunk.viteMetadata?.importedCss || []) files.add(`/${css}`);
    for (const imported of chunk.imports || []) {
      const dependency = chunksByFile.get(imported);
      if (dependency) includeChunk(dependency);
    }
  }

  const entry = chunks.find((chunk) => chunk.isEntry);
  if (!entry) throw new Error("Unable to build the offline app shell: Vite entry chunk is missing.");
  includeChunk(entry);

  for (const name of OFFLINE_CORE_CHUNKS) {
    const chunk = chunksByName.get(name);
    if (!chunk) throw new Error(`Unable to build the offline app shell: ${name} chunk is missing.`);
    includeChunk(chunk);
  }

  return [...files].sort();
}

export default function mhtalkServiceWorker() {
  let outDir = "dist";
  return {
    name: "mhtalk-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle(_options, bundle) {
      const precache = selectPrecacheFiles(bundle);
      const template = readFileSync(resolve(here, "sw.js"), "utf8");
      const indexHtml = readFileSync(resolve(outDir, "index.html"), "utf8");
      const hash = createHash("sha256").update(template).update(indexHtml).update(precache.join("\n"));
      for (const file of PUBLIC_SHELL) {
        try {
          hash.update(readFileSync(resolve(outDir, `.${file}`)));
        } catch {
          /* optional file */
        }
      }
      const version = hash.digest("hex").slice(0, 12);
      const source = template
        .replace('"__MHTALK_SW_VERSION__"', JSON.stringify(version))
        .replace("[/* __MHTALK_SW_PRECACHE__ */]", JSON.stringify(precache, null, 2));
      writeFileSync(resolve(outDir, "sw.js"), source);
      // "App update" in Settings reads this to tell the user what's new.
      writeFileSync(resolve(outDir, "release-notes.json"), readFileSync(resolve(here, "../src/releaseNotes.json"), "utf8"));
    },
  };
}
