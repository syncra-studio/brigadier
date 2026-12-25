import { existsSync, lstatSync, mkdirSync, renameSync, symlinkSync } from "node:fs";
import path from "node:path";

/**
 * Chromium's folder. On macOS its files are in `chromium.noindex`, the only name Spotlight skips, as it writes
 * thousands a day; `chromium` is a link to it, so an older version and every kept path still find them.
 */
export function browserData(dataDir: string): string {
  const named = path.join(dataDir, "chromium");
  const kept = `${named}.noindex`;
  if (process.platform !== "darwin" || lstatSync(named, { throwIfNoEntry: false })?.isSymbolicLink()) return named;
  try {
    if (existsSync(named)) renameSync(named, kept);
    else mkdirSync(kept, { recursive: true, mode: 0o700 });
    symlinkSync(path.basename(kept), named);
  } catch (error) {
    console.error("Could not keep Spotlight out of the browser's data:", error);
  }
  return existsSync(named) ? named : kept;
}
