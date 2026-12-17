import { NativeModule, requireNativeModule } from "expo-modules-core";

export type LiveActivityPhase = "working" | "needs" | "done" | "error";
/** A row's one mark, as the app shows it: "" for none. */
export type LiveActivityMark = "working" | "approval" | "question" | "failed" | "limit" | "unread" | "";

/** One chat on a Mac's card (crates/daemon/src/remote/activity.rs makes the same while the phone is locked). */
export type LiveActivityRow = {
  id: string;
  project: string;
  /** Its project's picked emoji or tag ("emoji:…", "tag:…"), else "". */
  icon: string;
  /** Its project's id when its badge shows a logo: the file the card reads from the shared folder (src/lists/logos.ts). */
  logo?: string;
  title: string;
  mark: LiveActivityMark;
};

/** A Mac's one card: its most urgent chats, and the counts of all. */
export type LiveActivityState = { state: LiveActivityPhase; working: number; needs: number; more: number; rows: LiveActivityRow[] };

export type LiveActivityInfo = { id: string; mac: string; state: string; rows: number; activityState: string; token: string };

export type LiveActivityStartResult = {
  id: string;
  token: string;
};

declare class Notify extends NativeModule<{
  liveActivityToken: (e: { id: string; mac: string; token: string }) => void;
  liveActivityState: (e: { id: string; mac: string; state: string }) => void;
}> {
  /**
   * This phone's notification key N (X25519, base64), made the first time and kept in the Keychain group the
   * extension shares, with this phone's device id and the words the extension shows (app/shared/away.ts PUSH_WORDS).
   */
  key(device: string, words: Record<string, string>): Promise<string>;
  /** The folder, as a `file://` URI, the card reads project logos from (src/lists/logos.ts); null without the App Group. */
  logoFolder: string | null;
  liveActivitySupported(): boolean;
  liveActivityList(): LiveActivityInfo[];
  /** Shows `state` on the Mac's card, starting it if none is up. */
  liveActivityStart(mac: string, state: LiveActivityState): Promise<LiveActivityStartResult>;
  liveActivityUpdate(mac: string, state: LiveActivityState): Promise<boolean>;
  /** Ends the Mac's card ("*": every one), showing `state` until `dismissalPolicy` ("immediate", "after:<s>"). */
  liveActivityEnd(mac: string, state?: LiveActivityState | null, dismissalPolicy?: string | null): Promise<boolean>;
}

export default requireNativeModule<Notify>("Notify");
