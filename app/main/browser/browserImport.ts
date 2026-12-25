// Settings › Browser, main's half: Rust (crates/cli/src/browser/imports.rs) reads the other browser's
// sign-ins and copies its site storage; main sets the cookies in the profile's session, which only it can reach, and
// puts the site storage in place while no session has it open [D725].
import path from "node:path";

import { app, type CookiesSetDetails, dialog, nativeImage, session, shell, webContents, WebContentsView } from "electron";

import { allowQuit } from "../tray";
import { handleFromApp } from "./appPage";
import { pauseDateTracking } from "./browserClearData";
import { applyStagedStorage, dropCopied, placeCopied } from "./browserImportStaged";
import { profileOfStorage, profilePartition } from "./profiles";
import { CHECK_COOKIE, cookieUrl } from "./sessionCookies";

/** A cookie as Rust read it (crates/browser-data). */
type ReadCookie = {
  name: string;
  value: string;
  domain: string;
  host_only: boolean;
  path: string;
  expires_unix: number | null;
  secure: boolean;
  http_only: boolean;
  same_site: "None" | "Lax" | "Strict" | null;
  source_insecure: boolean;
  /** Kept per top-level site (CHIPS): the other half of its key. */
  partition?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
};

/** The longest Chromium lets a cookie live, and what a session cookie gets. */
const SESSION_COOKIE_SECONDS = 400 * 24 * 60 * 60;
const SAME_SITE = { None: "no_restriction", Lax: "lax", Strict: "strict" } as const;

/** The arguments that set a read cookie again, in the shape it had: host-only stays host-only. */
function cookieDetails(cookie: ReadCookie, nowSeconds: number): CookiesSetDetails {
  // A name's prefix is a promise the store holds it to, which not every browser checks as it saves one.
  const host = cookie.name.startsWith("__Host-");
  const secure = cookie.secure || host || cookie.name.startsWith("__Secure-");
  // Sent everywhere without Secure is refused here, so it goes as one that never said.
  const sameSite = cookie.same_site && (secure || cookie.same_site !== "None") ? SAME_SITE[cookie.same_site] : "unspecified";
  const lasts = cookie.expires_unix !== null || !CHECK_COOKIE.test(cookie.name);
  return {
    url: cookieUrl(cookie.domain, secure, cookie.source_insecure),
    name: cookie.name,
    value: cookie.value,
    path: host ? "/" : cookie.path.startsWith("/") ? cookie.path : `/${cookie.path}`,
    secure,
    httpOnly: cookie.http_only,
    sameSite,
    ...(cookie.host_only || host ? {} : { domain: cookie.domain }),
    // Electron would drop a session cookie at quit; here its copy is never made, so give it the date now.
    ...(lasts ? { expirationDate: cookie.expires_unix ?? nowSeconds + SESSION_COOKIE_SECONDS } : {}),
  };
}

/** Sets partitioned cookies, which Electron's own cookies can't, over the debugger of a page of this import's own, never loaded. */
async function setPartitioned(profile: string, cookies: ReadCookie[], nowSeconds: number): Promise<PromiseSettledResult<unknown>[]> {
  if (cookies.length === 0) return [];
  const view = new WebContentsView({ webPreferences: { partition: profilePartition(profile) } });
  try {
    view.webContents.debugger.attach("1.3");
    return await Promise.allSettled(
      cookies.map(async (cookie) => {
        const { expirationDate: expires, sameSite: _, ...details } = cookieDetails(cookie, nowSeconds);
        const sameSite = cookie.same_site ? { sameSite: cookie.same_site } : {};
        const { success } = await view.webContents.debugger.sendCommand("Network.setCookie", { ...details, ...sameSite, expires, partitionKey: cookie.partition });
        if (!success) throw new Error("Network.setCookie refused it");
      }),
    );
  } finally {
    if (view.webContents.debugger.isAttached()) view.webContents.debugger.detach();
    view.webContents.close();
  }
}

/** Why the store refused a cookie, as a reason the page has words for. */
function refusal(error: unknown): string {
  const text = String(error);
  if (/MAX_SIZE/.test(text)) return "too_big";
  return /INVALID|DISALLOWED|Sanitizing|Deserializing/.test(text) ? "invalid" : "refused";
}

/** Profiles whose session Chromium has open this run; Electron can't close one, so its files can't change. */
const openSessions = new Set<string>();
const icons = new Map<string, string | null>();

type Args = { profile: string; path: string; cookies: ReadCookie[]; replaced: boolean; alone: boolean; format?: "csv" | "json" };

const OPS: Record<string, (args: Args) => unknown> = {
  icon: async ({ path: file }) => {
    const cached = icons.get(file);
    if (cached) return cached;
    // app.getFileIcon ends the whole app on macOS (SIGTRAP on Electron's build here), even for Safari.
    const icon = process.platform === "darwin" ? nativeImage.createThumbnailFromPath(file, { width: 64, height: 64 }) : app.getFileIcon(file, { size: "large" });
    const dataUrl = await icon.then((image) => (image.isEmpty() ? null : image.toDataURL()), () => null);
    if (dataUrl) icons.set(file, dataUrl);
    return dataUrl;
  },
  /**
   * Puts the site storage Rust copied in place, and clears a replaced profile's sign-ins, its own site storage too.
   * `alone`: no cookie follows, so when it can't be placed the profile keeps its own.
   */
  siteData: async ({ profile, replaced, alone }) => {
    let siteStorage: ReturnType<typeof placeCopied> = null;
    let failed = false;
    try {
      siteStorage = placeCopied(profile, openSessions.has(profile), replaced);
    } catch (error) {
      if (alone) throw error;
      failed = true;
      console.warn("Could not place imported site storage:", profile, error);
    }
    if (replaced) {
      const target = session.fromPartition(profilePartition(profile));
      const storages = ["cookies", "cachestorage", "serviceworkers", ...(siteStorage === "copied" ? [] : ["localstorage", "indexdb"])];
      await target.clearStorageData({ storages: storages as never });
      target.flushStorageData();
    }
    return { siteStorage, failed };
  },
  dropSiteData: ({ profile }) => dropCopied(profile),
  /** One batch: how many landed, and why the store refused the others. */
  cookies: async ({ profile, cookies }) => {
    const target = session.fromPartition(profilePartition(profile));
    const now = Math.floor(Date.now() / 1000);
    pauseDateTracking(profile, true);
    try {
      const plain = cookies.filter((cookie) => !cookie.partition);
      const settled = [
        ...(await Promise.allSettled(plain.map(async (cookie) => target.cookies.set(cookieDetails(cookie, now))))),
        ...(await setPartitioned(profile, cookies.filter((cookie) => cookie.partition), now)),
      ];
      const refused = settled.flatMap((each) => (each.status === "rejected" ? [refusal(each.reason)] : []));
      const left = [...new Set(refused)].map((why) => ({ why, count: refused.filter((each) => each === why).length }));
      return { set: settled.length - refused.length, left };
    } finally {
      pauseDateTracking(profile, false);
    }
  },
  settled: async ({ profile, replaced }) => {
    const target = session.fromPartition(profilePartition(profile));
    await target.cookies.flushStore();
    // Their pages were signed in as someone else: the page said they would reload.
    if (!replaced) return;
    for (const contents of webContents.getAllWebContents()) {
      if (contents.session === target && contents.getType() === "webview") contents.reload();
    }
  },
  restart: () => {
    // The page's button said it: no second question.
    allowQuit();
    app.relaunch();
    app.quit();
  },
  access: () => {
    if (process.platform === "darwin") void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles");
  },
  pickZip: async () => {
    const picked = await dialog.showOpenDialog({
      title: "Choose Safari export ZIP",
      properties: ["openFile"],
      filters: [{ name: "Safari Export", extensions: ["zip"] }],
    });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  },
  pickPasswordsFile: async () => {
    const picked = await dialog.showOpenDialog({
      title: "Choose passwords export file",
      properties: ["openFile"],
      filters: [{ name: "Passwords Export", extensions: ["csv", "json"] }],
    });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  },
  /** Where Brigadier Vault's export goes, as CSV or JSON; Rust writes it, readable by the user alone. */
  savePasswordsFile: async ({ format }) => {
    const ext = format === "json" ? "json" : "csv";
    const picked = await dialog.showSaveDialog({
      title: "Export Brigadier Vault",
      defaultPath: path.join(app.getPath("downloads"), `brigadier-vault-export.${ext}`),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    return picked.canceled ? null : (picked.filePath ?? null);
  },
};

export function installBrowserImport(): void {
  // Before any session opens.
  applyStagedStorage();
  app.on("session-created", (created) => {
    const profile = profileOfStorage(created.storagePath);
    if (profile) openSessions.add(profile);
  });
  handleFromApp("brigadier:browser-import", (_event, op: string, args: Args) => {
    const run = OPS[op];
    if (!run) throw new Error(`No browser import operation ${op}`);
    return run(args);
  });
}
