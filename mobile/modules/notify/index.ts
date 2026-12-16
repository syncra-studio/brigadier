import { NativeModule, requireNativeModule } from "expo-modules-core";

export type LiveActivityPhase = "working" | "needs" | "done" | "error";

export type LiveActivityAttrs = {
  mac: string;
  session: string;
  project: string;
  title: string;
  /** Its project's picked emoji or tag ("emoji:…", "tag:…"), else "". */
  projectIcon?: string;
  /** Its project's logo as kept on the device (a file:// URI), and its kind ("svg", "png"…); the activity carries a small copy. */
  projectIconUri?: string;
  projectIconKind?: string;
};

export type LiveActivityState = {
  state: LiveActivityPhase;
  detail: string;
  startedAt: number;
  pendingCount: number;
  title?: string;
};

export type LiveActivityInfo = Omit<LiveActivityAttrs, "projectIconUri" | "projectIconKind"> &
  LiveActivityState & {
    id: string;
    activityState: string;
    token: string;
    hasProjectIcon: boolean;
  };

export type LiveActivityStartResult = {
  id: string;
  token: string;
};

declare class Notify extends NativeModule<{
  liveActivityToken: (e: { id: string; mac: string; session: string; token: string }) => void;
  liveActivityState: (e: { id: string; mac: string; session: string; state: string }) => void;
}> {
  /**
   * This phone's notification key N (X25519, base64), made the first time and kept in the Keychain group the
   * extension shares, with this phone's device id and the words the extension shows (app/shared/away.ts PUSH_WORDS).
   */
  key(device: string, words: Record<string, string>): Promise<string>;
  liveActivitySupported(): boolean;
  liveActivityList(): LiveActivityInfo[];
  liveActivityStart(attrs: LiveActivityAttrs, state: LiveActivityState): Promise<LiveActivityStartResult>;
  liveActivityUpdate(session: string, state: LiveActivityState, mac?: string | null): Promise<boolean>;
  liveActivityEnd(session: string, state?: LiveActivityState | null, dismissalPolicy?: string | null, mac?: string | null): Promise<boolean>;
}

export default requireNativeModule<Notify>("Notify");
