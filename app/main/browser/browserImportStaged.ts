// Site storage an import copied. Rust (crates/cli/src/browser/imports/place.rs) writes it beside the profiles as
// `<folder>.new`, whole or not at all here. It goes into the profile at once, or, as a session Chromium has open holds
// its folders, waits as `<folder>` for the next start, when none is.
import fs from "node:fs";
import path from "node:path";

import { app } from "electron";

import { profileFolderName } from "./profiles";

const SITE_STORAGE = ["Local Storage", "IndexedDB"];
const COPIED = ".new";

const stagedRoot = () => path.join(app.getPath("userData"), "browser-import-staged");
const partitionsRoot = () => path.join(app.getPath("userData"), "Partitions");
const remove = (place: string) => fs.rmSync(place, { recursive: true, force: true });

const places = (from: string, target: string, name: string) => ({
  fresh: path.join(from, name),
  dest: path.join(target, name),
  old: path.join(target, `${name}.old`),
});

function putBack(dest: string, old: string): void {
  if (!fs.existsSync(old)) return;
  remove(dest);
  fs.renameSync(old, dest);
}

/** Settles a swap the app's end cut short: over when the new folder had arrived, else undone. */
function mend(from: string, target: string): void {
  for (const name of SITE_STORAGE) {
    const { fresh, dest, old } = places(from, target, name);
    if (fs.existsSync(fresh) || !fs.existsSync(dest)) putBack(dest, old);
    else remove(old);
  }
}

/** Moves `from`'s folders into `target`, no session having it open. An old one goes only once the new one is in place. */
function swapIn(from: string, target: string): void {
  fs.mkdirSync(target, { recursive: true });
  mend(from, target);
  for (const name of SITE_STORAGE) {
    const { fresh, dest, old } = places(from, target, name);
    if (!fs.existsSync(fresh)) continue;
    if (fs.existsSync(dest)) fs.renameSync(dest, old);
    try {
      try {
        fs.renameSync(fresh, dest);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        fs.cpSync(fresh, dest, { recursive: true });
      }
    } catch (error) {
      putBack(dest, old);
      throw error;
    }
    // The new one first: with it still there, a start would undo the swap.
    remove(fresh);
    remove(old);
  }
}

/** Puts what waited for this start in place. Call before any session opens. */
export function applyStagedStorage(): void {
  let staged: string[];
  try {
    staged = fs.readdirSync(stagedRoot());
  } catch {
    return;
  }
  for (const folder of staged) {
    try {
      const from = path.join(stagedRoot(), folder);
      // An import that never got to its sign-ins: its site storage alone would mix two people's.
      if (folder.endsWith(COPIED)) mend(from, path.join(partitionsRoot(), folder.slice(0, -COPIED.length)));
      else swapIn(from, path.join(partitionsRoot(), folder));
      remove(from);
    } catch (error) {
      console.warn("Could not apply staged browser storage:", folder, error);
    }
  }
}

/** Drops what Rust copied for `profile`, its import being cancelled. */
export const dropCopied = (profile: string): void => remove(path.join(stagedRoot(), profileFolderName(profile) + COPIED));

/**
 * Puts what Rust copied for `profile` in place, or has it wait for the next start when the profile is `open`; null with
 * nothing copied. A `replaced` profile keeps none of its own that waited, nor of what's in its folder.
 */
export function placeCopied(profile: string, open: boolean, replaced: boolean): "copied" | "nextStart" | null {
  const folder = profileFolderName(profile);
  const [waiting, target] = [path.join(stagedRoot(), folder), path.join(partitionsRoot(), folder)];
  const copied = waiting + COPIED;
  const names = SITE_STORAGE.filter((name) => fs.existsSync(path.join(copied, name)));
  if (replaced || names.length > 0) remove(waiting);
  if (names.length === 0) return (remove(copied), null);
  if (open) return (fs.renameSync(copied, waiting), "nextStart");
  swapIn(copied, target);
  if (replaced) for (const name of SITE_STORAGE) if (!names.includes(name)) remove(path.join(target, name));
  remove(copied);
  return "copied";
}
