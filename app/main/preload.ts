import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

// A MessagePort can't cross contextBridge, so it reaches the page as a transfer.
ipcRenderer.on("daemon-port", (event) => {
  window.postMessage("daemon-port", window.location.origin, event.ports);
});
window.addEventListener("message", (event) => {
  if (event.source === window && event.data === "daemon-port-ready") ipcRenderer.send("daemon-port-ready");
});

// Native Undo roles can bypass page keydown on macOS; the page gets first refusal, then text undo.
ipcRenderer.on("menu", (_event, command) => {
  if (command !== "undo") return;
  const target = document.activeElement ?? document.body;
  const key = new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: process.platform === "darwin", ctrlKey: process.platform !== "darwin", bubbles: true, cancelable: true });
  if (target.dispatchEvent(key)) ipcRenderer.send("text-undo");
});

// What the page asks of main (main.ts): the native folder and file pickers, the menu's commands, and the intro's window staging (intro.ts).
ipcRenderer.on("full-screen", (_event, on: boolean) => document.documentElement.toggleAttribute("data-fullscreen", on));

// The platform main draws the window for, which a dev flag can stand in for (main.ts).
/** A device window's own fit (device-windows.ts). */
type DeviceWindowSet = { top?: boolean; aspect?: { ratio: number; extraW: number; extraH: number; minW: number; x: number; y: number; zoomed?: boolean }; size?: { w: number; h: number }; through?: boolean; move?: { x: number; y: number; done?: boolean }; turned?: number };
const platform = process.argv.find((arg) => arg.startsWith("--brigadier-platform="))?.split("=")[1] ?? process.platform;

contextBridge.exposeInMainWorld("brigadier", {
  platform,
  square: process.argv.includes("--brigadier-tabs=square"),
  onDaemonWarning: (pid: number | undefined, listener: (warning: boolean) => void) => {
    let active = true;
    const heard = (_event: unknown, warning: boolean) => listener(warning);
    ipcRenderer.on("daemon-warning", heard);
    void ipcRenderer.invoke("daemon-warning", pid).then((warning) => active && listener(warning));
    return () => { active = false; ipcRenderer.off("daemon-warning", heard); };
  },
  onDaemonFailed: (listener: (why: string) => void) => {
    const heard = (_event: unknown, why: string) => listener(why);
    ipcRenderer.on("daemon-failed", heard);
    void ipcRenderer.invoke("daemon-failed").then((why: string | null) => why && listener(why));
    return () => void ipcRenderer.off("daemon-failed", heard);
  },
  recovered: (): Promise<boolean> => ipcRenderer.invoke("recovered"),
  trafficLights: (x: number) => ipcRenderer.send("traffic-lights", x),
  haptic: (pattern: "generic" | "alignment" | "level") => ipcRenderer.send("haptic", pattern),
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  pickFolders: (options?: { at?: string; multi?: boolean }) => ipcRenderer.invoke("pick-folders", options),
  pickFile: (title: string, at?: string) => ipcRenderer.invoke("pick-file", { title, at }),
  /** Touch ID for `reason` ("export your Brigadier Vault credentials"); `unavailable` where there's none, which passes. */
  verifyIdentity: (reason: string): Promise<{ ok: boolean; cancelled?: boolean; unavailable?: boolean }> => ipcRenderer.invoke("verify-identity", reason),
  onMenu: (listener: (command: string, paths?: string[]) => void) => {
    const heard = (_event: unknown, command: string, paths?: string[]) => listener(command, paths);
    ipcRenderer.on("menu", heard);
    return () => void ipcRenderer.off("menu", heard);
  },
  onScrollWheel: (
    listener: (sample: { phase: number; momentumPhase: number; dx: number; dy: number; precise: boolean; timestamp: number; x: number; y: number; pages: boolean }) => void,
  ) => {
    const heard = (_event: unknown, raw: Parameters<typeof listener>[0]) => {
      const zoom = webFrame.getZoomFactor() || 1;
      listener(zoom === 1 ? raw : { ...raw, x: raw.x / zoom, y: raw.y / zoom });
    };
    ipcRenderer.on("scroll-wheel", heard);
    return () => void ipcRenderer.off("scroll-wheel", heard);
  },
  presses: (): Promise<number> => ipcRenderer.invoke("brigadier:presses"),
  closesTab: (on: boolean) => ipcRenderer.send("closes-tab", on),
  ignoreMenuKeys: (on: boolean | "device") => ipcRenderer.send("ignore-menu-keys", on),
  openLink: (url: string) => ipcRenderer.send("open-link", url),
  takesLinks: () => ipcRenderer.send("takes-links"),
  defaultBrowser: (): Promise<boolean> => ipcRenderer.invoke("default-browser"),
  makeDefaultBrowser: (): Promise<boolean> => ipcRenderer.invoke("make-default-browser"),
  // Device windows (device/views.ts): the layout's list to keep, a window closed or moved, one brought forward.
  deviceWindows: (list: { device: string; x: number; y: number; w: number; h: number; session?: string; pip?: boolean }[]) => ipcRenderer.send("device-windows", list),
  onDeviceWindow: (listener: (what: "closed" | "bounds", device: string, session: string, bounds?: { x: number; y: number; w: number; h: number; moved?: boolean }, pip?: boolean) => void) => {
    const heard = (_event: unknown, what: "closed" | "bounds", device: string, session: string, bounds?: { x: number; y: number; w: number; h: number; moved?: boolean }, pip?: boolean) => listener(what, device, session, bounds, pip);
    ipcRenderer.on("device-window", heard);
    return () => void ipcRenderer.off("device-window", heard);
  },
  focusDeviceWindow: (device: string) => ipcRenderer.send("device-window-focus", device),
  openChat: (session: string) => ipcRenderer.send("device-window-chat", session),
  // A device's window asks something of the app (main.ts's toMain).
  toMain: (command: string, args?: string[]) => ipcRenderer.send("to-main", command, args),
  deviceWindowLeft: () => ipcRenderer.send("device-window-left"),
  // A device window's own fit: Stay on top, its phone's shape, a PiP's size, and whether a press there goes through.
  deviceWindowSet: (set: DeviceWindowSet) => ipcRenderer.send("device-window-set", set),
  openDeviceHub: (device: string) => ipcRenderer.send("open-device-hub", device),
  symbol: (name: string): Promise<{ url: string; width: number; height: number } | null> => ipcRenderer.invoke("symbol", name),
  // Device screens drawn natively under the page (main's screens.ts): the port the helpers hand them to, where each shows.
  screens: {
    service: (): Promise<{ service: string; ready: string[] } | { error: string }> => ipcRenderer.invoke("screens-service"),
    show: (shown: { id: string; device: string; rect: number[]; clip: number[]; radius: number; turn: number; colour: number[]; base: number[]; order: number; page: number[] }) => ipcRenderer.send("screen-show", shown),
    hide: (id: string) => ipcRenderer.send("screen-hide", id),
    onReady: (listener: (device: string) => void) => {
      const heard = (_event: unknown, device: string) => listener(device);
      ipcRenderer.on("screen-ready", heard);
      return () => void ipcRenderer.off("screen-ready", heard);
    },
    onFailure: (listener: (id: string, reason: string) => void) => {
      const heard = (_event: unknown, id: string, reason: string) => listener(id, reason);
      ipcRenderer.on("screen-failed", heard);
      return () => void ipcRenderer.off("screen-failed", heard);
    },
  },
  copyFeedback: (item: { text: string } | { png: string }, url?: string): Promise<void> => ipcRenderer.invoke("feedback-copy", item, url),
  feedbackScreenshot: (): Promise<string> => ipcRenderer.invoke("feedback-screenshot"),
  saveAttachment: (at: string, name: string): Promise<boolean> => ipcRenderer.invoke("save-attachment", at, name),
  /** A device's screenshot or recording, by its `/capture/...` path (captures.ts): dragged out, shown in the file manager, its
   *  right-click menu (`send`: with Send to Chat, picked as the file's path), copied, saved to the Desktop (`saved`: the copy's
   *  path), or why one wasn't saved; "close" when its banner should go. */
  capture: (
    what: "drag" | "reveal" | "menu" | "copy" | "save" | "failed",
    at: string,
    extra?: boolean | string,
  ): Promise<{ send: string } | { saved: string } | "close" | "done" | undefined> =>
    ipcRenderer.invoke("capture", what, at, extra),
  /** What an open file's tab asks of the system, by the file's place on this computer (files.ts). */
  file: (what: string, at: string, app?: string): Promise<unknown> => ipcRenderer.invoke("file", what, at, app),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  notify: (notice: { title: string; body: string; silent: boolean; sound?: string; session?: string }) => ipcRenderer.invoke("notify", notice),
  /** Settings' Sound row: plays one once; picks a file of the user's for notices (notices.ts). */
  playNoticeSound: (name: string) => ipcRenderer.send("play-notice-sound", name),
  chooseNoticeSound: (): Promise<boolean | "long"> => ipcRenderer.invoke("choose-notice-sound"),
  badge: (count: number) => ipcRenderer.send("badge", count),
  running: (sessions: { id: string; title: string }[]) => ipcRenderer.send("running", sessions),
  /** What a Quit would end, so it asks first (tray.ts). */
  working: (counts: { chats: number; workers: number; background: number }) => ipcRenderer.send("working", counts),
  /** The sessions using the computer or in line for it, and the chat each is in, for the menu bar item [D957]. */
  usingComputer: (using: { id: string; chat: string; title: string; queued: boolean }[]) => ipcRenderer.send("using-computer", using),
  /** The menu bar item's Stop, for the session using the computer. */
  onComputerStop: (heard: (id: string) => void) => {
    const listener = (_event: unknown, id: string) => heard(id);
    ipcRenderer.on("computer-stop", listener);
    return () => void ipcRenderer.off("computer-stop", listener);
  },
  onNoticeClick: (listener: (session: string) => void) => {
    const heard = (_event: unknown, session: string) => listener(session);
    ipcRenderer.on("notice-click", heard);
    return () => void ipcRenderer.off("notice-click", heard);
  },
  /** Several main windows (windows.ts): the chat this one shows, the chats the others show, and opening one. */
  windowShows: (chat: string | null) => ipcRenderer.send("window-shows", chat),
  onWindows: (listener: (chats: string[]) => void) => {
    const heard = (_event: unknown, chats: string[]) => listener(chats);
    ipcRenderer.on("windows", heard);
    return () => void ipcRenderer.off("windows", heard);
  },
  focusChat: (chat: string) => ipcRenderer.send("focus-chat", chat),
  openWindow: (at: { space?: string; chat?: string }) => ipcRenderer.send("open-window", at),
  /** The app's own update, offered, downloading or ready (update.ts) [D2003, D1]. */
  appUpdate: () => ipcRenderer.invoke("app-update"),
  onAppUpdate: (listener: (update: unknown) => void) => {
    const heard = (_event: unknown, update: unknown) => listener(update);
    ipcRenderer.on("app-update", heard);
    return () => void ipcRenderer.off("app-update", heard);
  },
  downloadUpdate: () => ipcRenderer.send("download-update"),
  cancelUpdateDownload: () => ipcRenderer.send("cancel-update-download"),
  restartToUpdate: () => ipcRenderer.send("restart-to-update"),
  /** Settings › Updates: the last check's progress, and Check now (update.ts). */
  updateStatus: () => ipcRenderer.invoke("update-status"),
  onUpdateStatus: (listener: (update: unknown) => void) => {
    const heard = (_event: unknown, update: unknown) => listener(update);
    ipcRenderer.on("update-status", heard);
    return () => void ipcRenderer.off("update-status", heard);
  },
  checkForUpdates: () => ipcRenderer.send("check-for-updates"),
  setBetaUpdates: (on: boolean) => ipcRenderer.send("set-beta-updates", on),
  notificationState: () => ipcRenderer.invoke("notification-state"),
  openNotificationSettings: () => ipcRenderer.send("open-notification-settings"),
  showWindow: () => ipcRenderer.send("show-window"),
  openPrivacySettings: (pane: "accessibility" | "screenRecording") => ipcRenderer.send("open-privacy-settings", pane),
  ownWindow: () => ipcRenderer.invoke("own-window"),
  introBegin: () => ipcRenderer.invoke("intro-begin"),
  introDim: () => ipcRenderer.invoke("intro-dim"),
  introShaped: () => ipcRenderer.invoke("intro-shaped"),
  introLights: () => ipcRenderer.invoke("intro-lights"),
  introDimOut: (fadeMs: number) => ipcRenderer.invoke("intro-dim-out", fadeMs),
  introFinish: (fadeMs: number) => ipcRenderer.invoke("intro-finish", fadeMs),
  introRelease: () => ipcRenderer.invoke("intro-release"),
  introSound: () => ipcRenderer.invoke("intro-sound"),
  replayIntro: () => ipcRenderer.send("replay-intro"),
  onIntroEnded: (listener: () => void) => {
    const heard = () => listener();
    ipcRenderer.on("intro-ended", heard);
    return () => void ipcRenderer.off("intro-ended", heard);
  },
});

// The browser's door, for the tabs' <webview> layer (app/ui/src/browser/layer.ts); main answers only the app's top frame.
contextBridge.exposeInMainWorld("brigadierShell", {
  profilePartition: (profileId: string) => ipcRenderer.invoke("brigadier:profile-partition", profileId),
  guestFavicon: (id: number, href: string) => ipcRenderer.invoke("brigadier:guest-favicon", id, href),
  siteFavicon: (profileId: string, href: string) => ipcRenderer.invoke("brigadier:site-favicon", profileId, href),
  tabSeen: (guest: number, seen: boolean) => ipcRenderer.send("brigadier:tab-seen", guest, seen),
  peekOpen: (on: boolean) => ipcRenderer.send("peek-open", on),
  peekGuest: (guest: number, on: boolean) => ipcRenderer.send("brigadier:peek-guest", guest, on),
  onGuestPopup: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-popup", (_event, details) => listener(details)),
  keepHistory: (tab: string, guest: number | null) => ipcRenderer.invoke("brigadier:keep-history", tab, guest),
  onGuestWindow: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-window", (_event, details) => listener(details)),
  onGuestPermission: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-permission", (_event, details) => listener(details)),
  onGuestPermissionRefused: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-permission-refused", (_event, details) => listener(details)),
  onGuestEscape: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-escape", (_event, details) => listener(details)),
  onGuestAction: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-action", (_event, details) => listener(details)),
  onGuestKey: (listener: () => void) => void ipcRenderer.on("brigadier:guest-key", () => listener()),
  onPageSwipe: (listener: (details: unknown) => void) => {
    const heard = (_event: unknown, details: unknown) => listener(details);
    ipcRenderer.on("brigadier:page-swipe", heard);
    return () => void ipcRenderer.off("brigadier:page-swipe", heard);
  },
  // A key a page gave up (main's browser/guestKeys.ts). ⌘W, ⌘[ and ⌘] are the menu's, which never saw the press: they go
  // on as its commands; the rest to the page as presses (browser/keys.ts).
  onGuestShortcut: (listener: (key: string) => boolean) => void ipcRenderer.on("brigadier:guest-shortcut", (event, key: string) => {
    const command = ({ close: "close-tab", back: "back", forward: "forward" } as Record<string, string>)[key];
    if (command) ipcRenderer.emit("menu", event, command);
    else if (!listener(key)) ipcRenderer.send("brigadier:page-item-left", key);
  }),
  answerPermission: (request: number, answer: string) => ipcRenderer.invoke("brigadier:permission-answer", request, answer),
  openPermissionSettings: (device: string) => ipcRenderer.invoke("brigadier:permission-open-settings", device),
  devtools: (op: string, args: unknown) => ipcRenderer.invoke("brigadier:devtools", op, args),
  profiles: (op: string, args: unknown) => ipcRenderer.invoke("brigadier:profiles", op, args),
  browserImport: (op: string, args: unknown) => ipcRenderer.invoke("brigadier:browser-import", op, args),
  logins: (op: string, args: unknown) => ipcRenderer.invoke("brigadier:logins", op, args),
  onGuestLogin: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-login", (_event, details) => listener(details)),
  passkeys: (op: string, args: unknown) => ipcRenderer.invoke("brigadier:passkeys", op, args),
  onGuestPasskey: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-passkey", (_event, details) => listener(details)),
  onLocalCert: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:browser-local-cert", (_event, details) => listener(details)),
  onBrowserDates: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:browser-dates", (_event, details) => listener(details)),
  onGuestDownload: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-download", (_event, details) => listener(details)),
  cancelDownload: (id: number) => ipcRenderer.invoke("brigadier:download-cancel", id),
  agent: (call: unknown) => ipcRenderer.invoke("brigadier:agent", call),
  checkMockup: (url: string, viewport?: unknown) => ipcRenderer.invoke("brigadier:mockup-check", url, viewport),
  auditPage: (req: unknown) => ipcRenderer.invoke("brigadier:browser-audit", req),
  captureRect: (rect: { x: number; y: number; width: number; height: number; guest?: number; jpeg?: boolean }): Promise<string | null> =>
    ipcRenderer.invoke("brigadier:capture-rect", rect),
  onGuestSignIn: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:guest-sign-in", (_event, details) => listener(details)),
  onAgentEvent: (listener: (details: unknown) => void) => void ipcRenderer.on("brigadier:agent-event", (_event, details) => listener(details)),
});
