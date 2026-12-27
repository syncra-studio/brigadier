import { useEffect, useState } from "react";

import { agentCapture } from "../../browser/hands";
import { appIcon } from "../../browser/imports";
import { isPaused } from "../../browser/pause";
import { run } from "../../onboarding/api";
import { daemonRun } from "../../session/composer";
import { urlOf } from "../../session/files";
import { drawable } from "./image";

/*
 * The small pictures the live work card shows: the agent's page or its app's window, taken again and again while the
 * card is up. The last one is kept with the session, for a card still up once the app is back.
 */

/** The most a kept one takes: 64 KB, as its base64 [images.rs]. */
const MOST = (64 * 1024 * 4) / 3;
const AGAIN_MS = 2000;
// shortcut: held till the app quits, some 50 KB each; drop the oldest once that matters.
const last = new Map<string, string>();
/** Cards known to have none, so one scrolled back into view has its height at once. */
const none = new Set<string>();

/** What the card shows of it, its top at the card's shape, sharper first; null when none is small enough. */
async function small(source: string): Promise<string | null> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  for (const width of [640, 480, 320]) {
    canvas.width = Math.min(width, image.naturalWidth);
    const scale = canvas.width / image.naturalWidth;
    canvas.height = Math.round(Math.min(image.naturalHeight * scale, canvas.width / 1.6));
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, image.naturalHeight * scale);
    for (const quality of [0.8, 0.6, 0.4]) {
      const url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= MOST) return url;
    }
  }
  return null;
}

type Of = { tab: string } | { session: string };
async function take(of: Of): Promise<string | null> {
  if ("tab" in of) return isPaused(of.tab) ? null : `data:image/png;base64,${(await agentCapture(of.tab)).png}`;
  const { picture } = await run(["computer", "picture", of.session]);
  return typeof picture === "string" ? `data:image/png;base64,${picture}` : null;
}

/** Card `id`'s last picture in session `owner`, taking a new one of `of` every two seconds; without it, none are taken. Null when it has none, undefined till that's known. `live`: whether the card is up; its line, once done, shows none. */
export function usePicture(owner: string, id: string, of: Of | null, live: boolean): string | null | undefined {
  const [, drawn] = useState(0);
  const [kept, setKept] = useState<string | null | undefined>(() => (none.has(id) ? null : undefined));
  const what = of && JSON.stringify(of);
  useEffect(() => {
    if (!live || last.has(id)) return;
    let on = true;
    const url = urlOf(owner, id);
    void drawable(url).then((size) => {
      if (!size) none.add(id);
      if (on) setKept(size && url);
    });
    return () => void (on = false);
  }, [owner, id, live]);
  useEffect(() => {
    if (!what) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      // A page still loading, or a window that's gone, has none: the last one stays.
      const picture = document.visibilityState === "visible" ? await take(JSON.parse(what)).then((found) => found && small(found)).catch(() => null) : null;
      const fresh = picture && picture !== last.get(id);
      if (fresh) {
        last.set(id, picture);
        void daemonRun(["attach", owner, "live", id, picture.slice(picture.indexOf(",") + 1)]).catch(() => {});
      }
      if (!on) return;
      if (fresh) drawn((n) => n + 1);
      timer = setTimeout(next, AGAIN_MS);
    };
    void next();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [owner, id, what]);
  return last.get(id) ?? kept;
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
