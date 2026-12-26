// The browser's security foundations: which pages may be guests, what they may have, and what they keep.
// Browser features come by section.
import path from "node:path";

import { app, session } from "electron";

import { guardWebContents, handleFromApp, setAppPage } from "./appPage";
import { watchProfileCookies } from "./browserClearData";
import { installBrowserAgent, watchGuest, watchNetwork } from "./browserAgent";
import { installBrowserAudit } from "./browserAudit";
import { installMockupCheck } from "./mockupCheck";
import { watchDownloads } from "./browserDownloads";
import { installBrowserImport } from "./browserImport";
import { installBrowserLogins, installGuestLogins } from "./browserLogins";
import { installBrowserPasskeys } from "./browserPasskeys";
import { installBrowserDevtools, watchDevToolsLinks } from "./browserDevtools";
import { installDurableStorage, keepStorageOf } from "./durableStorage";
import { installGuestFavicon } from "./guestFavicon";
import { installGuestHistory, restoreHistory } from "./guestHistory";
import { installGuestKeys, installPeekKeys } from "./guestKeys";
import { installGuestSwipe } from "./guestSwipe";
import { installGuest, installGuestPopups, webOrBlank } from "./guestPopups";
import { installLocalCerts } from "./localCerts";
import { applyAppSessionPolicy, applyPermissionPolicy, installPermissionAnswers } from "./permissions";
import { isDeleting, installProfileStore } from "./profileStore";
import { isEphemeralProfile, isProfilePartition, profilePartition } from "./profiles";
import { keepSessionCookies } from "./sessionCookies";

const guestPasskeyPath = path.join(__dirname, "guestPasskey.js");
const cardBoxPath = path.join(__dirname, "cardBox.js");
const guestPasswordsPath = path.join(__dirname, "guestPasswords.js");
const guestFormsPath = path.join(__dirname, "guestForms.js");

/** The partitions main has named for a profile: the only sessions a guest may have. */
const profileSessions = new Set<string>();

/** Electron's own agent, naming Brigadier and Electron. */
let appAgent = "";

/** Pages see plain Chrome, its version reduced as Chrome's is: sites treat an "Electron" or "Brigadier" agent as an
 * embedded app, and Google drops an imported or active session when UA/Client-Hints contradict [D728]. The fallback, not a
 * session's agent: service and shared workers only take this one. Before ready, so every session starts with it. */
export function usePlainAgent(): void {
  appAgent = app.userAgentFallback;
  app.userAgentFallback = appAgent.replace(/ (Electron|Brigadier((%20| )?Dev)?)\/\S+/g, "").replace(/Chrome\/(\d+)[\d.]*/, "Chrome/$1.0.0.0");
}

/** Before the window opens, so its page's will-attach-webview is guarded. `origin` is the app's page. */
export function installBrowserHost(origin: string): void {
  setAppPage(origin);
  installDurableStorage();
  installPermissionAnswers();
  installGuestFavicon();
  installBrowserDevtools();
  installProfileStore();
  installBrowserAgent();
  installBrowserAudit();
  installMockupCheck();
  installBrowserImport();
  installBrowserLogins();
  installBrowserPasskeys();
  installLocalCerts();
  installGuestPopups();
  installPeekKeys();
  installGuestHistory();

  const ephemeralSessions = new WeakSet<Electron.Session>();
  const configureProfileSession = (created: Electron.Session, ephemeral: boolean) => {
    applyPermissionPolicy(created);
    // Only send the untouched Electron UA on fresh, unauthenticated Google sign-in pages — NEVER on cookie-bearing
    // sessions or background RotateCookies/ListAccounts/CheckCookie endpoints, which triggers GAIA revocation.
    created.webRequest.onBeforeSendHeaders({ urls: ["https://accounts.google.com/*"] }, ({ url, requestHeaders }, done) => {
      const cookie = String(requestHeaders.Cookie ?? requestHeaders.cookie ?? "");
      const hasSession = /\b(SID|__Secure-1PSID|__Secure-3PSID|LSID|__Host-1PLSID)=/.test(cookie);
      const isSignInPath = /^https:\/\/accounts\.google\.com\/(v3\/signin|signin|o\/oauth2|ServiceLogin|InteractiveLogin)/i.test(url);
      if (!hasSession && isSignInPath) {
        done({ requestHeaders: { ...requestHeaders, "User-Agent": appAgent } });
        return;
      }
      done({ requestHeaders });
    });
    if (!ephemeral) {
      keepSessionCookies(created);
      watchProfileCookies(created);
    }
    created.registerPreloadScript({ type: "frame", filePath: guestPasskeyPath });
    created.registerPreloadScript({ type: "frame", filePath: cardBoxPath });
    created.registerPreloadScript({ type: "frame", filePath: guestPasswordsPath });
    created.registerPreloadScript({ type: "frame", filePath: guestFormsPath });
    watchNetwork(created);
    watchDownloads(created);
  };

  // Ready has come, so the app's own session was made before this could hear it.
  applyAppSessionPolicy(session.defaultSession);
  app.on("session-created", (created) => {
    if (ephemeralSessions.has(created)) return;
    if (!isProfilePartition(created.storagePath)) {
      applyAppSessionPolicy(created);
      return;
    }
    configureProfileSession(created, false);
  });

  app.on("web-contents-created", (_event, contents) => {
    guardWebContents(contents);
    keepStorageOf(contents);
    if (contents.getType() === "webview") {
      installGuestKeys(contents);
      installGuestSwipe(contents);
      installGuest(contents);
      installGuestLogins(contents);
      watchGuest(contents);
      watchDevToolsLinks(contents);
    }
    contents.on("will-attach-webview", (attach, preferences, params) => {
      if (!profileSessions.has(params.partition ?? "") || !webOrBlank(params.src ?? "")) {
        console.warn("A guest refused:", params.partition, params.src);
        attach.preventDefault();
        return;
      }
      delete preferences.preload;
      preferences.nodeIntegration = false;
      // Sandboxed, so no Node reaches any frame: this only lets a frame preload (the passkey one) run in subframes too.
      preferences.nodeIntegrationInSubFrames = true;
      preferences.contextIsolation = true;
      preferences.sandbox = true;
      preferences.webSecurity = true;
      preferences.allowRunningInsecureContent = false;
      // Chromium's PDF viewer, the only plugin there is.
      preferences.plugins = true;
      restoreHistory(contents, params);
    });
  });

  handleFromApp("brigadier:profile-partition", (_event, profileId: string) => {
    if (isDeleting(profileId)) throw new Error("This profile is being deleted");
    const partition = profilePartition(profileId);
    if (isEphemeralProfile(profileId)) {
      const created = session.fromPartition(partition);
      if (!ephemeralSessions.has(created)) {
        ephemeralSessions.add(created);
        configureProfileSession(created, true);
      }
    }
    profileSessions.add(partition);
    return partition;
  });
}
