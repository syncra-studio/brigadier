import { useEffect, useState } from "react";

import { agentCapture } from "../../browser/hands";
import { appIcon } from "../../browser/imports";
import { isPaused } from "../../browser/pause";
import { run } from "../../onboarding/api";

/*
 * The small pictures the live work card shows: the agent's page or its app's window, taken again and again while the
 * card is up, and the last one kept for the row it folds to.
 */

/** Twice the card's width, so it's sharp. */
const WIDTH = 704;
const AGAIN_MS = 2000;
// shortcut: kept till the app quits, some 50 KB each; drop the oldest once that matters.
const last = new Map<string, string>();

async function small(source: string): Promise<string> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(WIDTH, image.naturalWidth);
  canvas.height = Math.round((image.naturalHeight * canvas.width) / image.naturalWidth);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

type Of = { tab: string } | { session: string };
async function take(of: Of): Promise<string | null> {
  if ("tab" in of) return isPaused(of.tab) ? null : `data:image/png;base64,${(await agentCapture(of.tab)).png}`;
  const { picture } = await run(["computer", "picture", of.session]);
  return typeof picture === "string" ? `data:image/png;base64,${picture}` : null;
}

/** The last picture taken for card `keep`, taking a new one of `of` every two seconds; without it, none are taken. */
export function usePicture(keep: string, of: Of | null): string | undefined {
  const [, drawn] = useState(0);
  const what = of && JSON.stringify(of);
  useEffect(() => {
    if (!what) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      // A page still loading, or a window that's gone, has none: the last one stays.
      const picture = document.visibilityState === "visible" ? await take(JSON.parse(what)).then((found) => found && small(found)).catch(() => null) : null;
      if (picture) last.set(keep, picture);
      if (!on) return;
      if (picture) drawn((n) => n + 1);
      timer = setTimeout(next, AGAIN_MS);
    };
    void next();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [keep, what]);
  return last.get(keep);
}

// Each app's icon by its name, once its path was known: a finished step says the name alone.
const icons = new Map<string, string>();

/** An app's own icon, main's cached lookup; undefined till it comes, or where it has none. */
export function useAppIcon(app: string | null, path: string | undefined): string | undefined {
  const [, drawn] = useState(0);
  useEffect(() => {
    if (!app || !path || icons.has(app)) return;
    let on = true;
    void appIcon(path).then((url) => {
      if (url) icons.set(app, url);
      if (url && on) drawn((n) => n + 1);
    }, () => {});
    return () => void (on = false);
  }, [app, path]);
  return app ? icons.get(app) : undefined;
}
