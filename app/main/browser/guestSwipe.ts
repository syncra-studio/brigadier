// Swiping Back and Forward over a tab's page walks the page's own history, as in browsers [D3110]. The page's wheel
// events never reach the app, so each of its frames tallies the swipe (guestSwipePage.ts) and sends it here as it goes;
// while the fingers are down it's passed to the app, which draws the arrow and goes Back or Forward (shell/titlebar.tsx).
import path from "node:path";
import type { WebContents, WebFrameMain } from "electron";

import { swipesPages, watchScrolls } from "../scrolls";

const PRELOAD = { id: "guest-swipe", type: "frame", filePath: path.join(__dirname, "guestSwipePage.js") } as const;

/** A tab's page: its trackpad swipes go to the app as `brigadier:page-swipe`, while the fingers are down and once as
 * they lift (or at the scroll's end, without the addon's lift). A mouse's scroll and momentum go nowhere. */
export function installGuestSwipe(guest: WebContents): void {
  // Before its first load, so every frame has it from its start, however long the page takes to load.
  if (!guest.session.getPreloadScripts().some(({ id }) => id === PRELOAD.id)) guest.session.registerPreloadScript(PRELOAD);
  const from = guest.id;
  // The app while the fingers are down, and what it was last told: a tally that comes later is dropped, so the arrow never
  // comes back after its end.
  let host: WebContents | null = null;
  let tally: { dx: number; events: number } | null = null;
  let frame: WebFrameMain | null = null;
  const tell = (end: boolean) => {
    if (host && tally && !host.isDestroyed()) host.send("brigadier:page-swipe", { from, ...tally, end });
  };
  guest.ipc.on("brigadier:guest-swipe", (event, dx: number, events: number) => {
    frame = event.senderFrame;
    if (!host || !events) return;
    tally = { dx, events };
    tell(false);
  });
  const over = (now: "begin" | "lift" | "end") => {
    tell(true);
    host = null;
    tally = null;
    if (frame && !frame.isDestroyed()) frame.send("brigadier:guest-swipe-fingers", now);
  };
  watchScrolls(guest, {
    begin: () => {
      over("begin");
      host = swipesPages() ? guest.hostWebContents : null;
    },
    lift: () => over("lift"),
    end: () => over("end"),
  });
  // A page that goes mid-swipe ends it, so its arrow never stays.
  guest.once("destroyed", () => tell(true));
}
