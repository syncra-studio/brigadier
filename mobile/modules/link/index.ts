import type { Snapshot } from "../../../app/shared/feedback";
import { NativeModule, requireNativeModule, requireNativeViewManager } from "expo-modules-core";
import type { ComponentType } from "react";
import type { ViewProps } from "react-native";
import type { Via } from "../../../app/shared/away";

/** A pass to a Mac's room on its relay (relay-wire "A phone's socket"): `key` and `sig` base64url, `until` unix s. */
export type Pass = { url: string; key: string; until: number; sig: string };
/** A Mac this phone has paired with, and the pass its last `hello` gave. Its psk stays in the Keychain, on the Swift side. */
export type Mac = { pk: string; id?: string; name: string; device: string; addresses: string[]; relay?: Pass };
/** A Mac offering itself on this network: its Bonjour service name, its key, and "1" while it shows an offer. */
export type Found = { name: string; pk: string; open: "0" | "1" };

/** How a stream reaches its Mac [D11, D71]. */
export type { Via };

/** Events carry their stream's number and its computer's key, so a superseded stream's are dropped. Each paired computer has its own stream. */
/** `path`: the network changed (Wi-Fi joined or left). `unlockTap`: the native lock cover's Unlock was tapped. */
declare class Link extends NativeModule<{
  data: (e: { b?: string; d?: Uint8Array; n: number; mac: string }) => void;
  closed: (e: { n: number; mac: string; paused?: number }) => void;
  path: () => void;
  unlockTap: () => void;
  speech: (e: { text?: string; final?: boolean; level?: number; error?: string }) => void;
  pastedImage: (e: { uri: string; mime: string; name: string; size: number }) => void;
}> {
  /** A screen to open at launch, from the `-screen` launch argument (simulator screenshots only). */
  screen: string | null;
  feedbackScreenshot?(): Promise<Snapshot>;
  /** This app's build number. */
  build: string;
  deflate?: boolean;
  /** Can stagger WebSocket opens on a silent relay while keeping the original dial alive. */
  raceRelay?: boolean;
  /** Where this install came from, so an update is fetched there (undefined on a build from before it). */
  store?: "TestFlight" | "App Store";
  /** "Touch ID" on a Touch ID phone, else "Face ID" (undefined on a build from before it). */
  biometry?: "Touch ID" | "Face ID";
  /** Face ID (or the passcode if Face ID is unavailable), asked once when pairing; false when cancelled. */
  unlock(reason: string): Promise<boolean>;
  /** Require Face ID's cover in its own window above every sheet and alert [D190]; `armed`: it goes up as the app leaves. Undefined off iOS and on older builds. */
  cover?(shown: boolean, armed: boolean): void;
  /** iOS's QuickLook over the app, read only, for a file on the phone (`file://…`): true once it's closed, false when there was no window to show it over. Undefined on older builds [D146]. */
  preview?(uri: string): Promise<boolean>;
  /** Direct (D71): a fresh local port and this phone's public addresses from it ("ip:port", IPv6 bracketed). */
  gather(): Promise<{ port: number; cands: string[] }>;
  /** `denied` when this phone may not use the local network. */
  browse(ms: number): Promise<{ found: Found[]; denied: boolean }>;
  /**
   * Opens the stream to `mac`, ending the one it had: targets are "ip:port", "bonjour:<name>" or a relay's phone socket URL, tried in order. `secret`
   * is the QR's `s` or the normalised code; "device" uses the saved psk. `seen`: the relay has no Mac now, and last had
   * it then (unix s, 0 if never). `paused`: the relay carries none of this Mac's streams until then (unix s; 0 with no
   * date: the relay's budget is spent).
   */
  connect(
    mode: "qr" | "code" | "device",
    mac: string,
    targets: string[],
    secret: string | null,
    recover?: boolean,
  ): Promise<{ check?: string; stream?: number; via?: Via; error?: "unreachable" | "refused" | "removed" | "closed" | "limited"; seen?: number; paused?: number }>;
  /**
   * A candidate stream to the paired Mac `mac` over `targets`, beside its open one, which it doesn't touch; its events
   * carry its own number. `promote` makes it `mac`'s open stream; `dropProbe` ends it.
   */
  probe(mac: string, targets: string[]): Promise<{ stream?: number; via?: Via; error?: "unreachable" | "refused" | "removed" | "closed" | "limited" }>;
  /** Plain bytes into the candidate stream, base64. */
  probeWrite(mac: string, b64: string): void;
  /** Plain bytes into the candidate stream directly over JSI. */
  probeWriteBytes?(mac: string, data: Uint8Array): void;
  /** The candidate becomes the open stream and the one it replaces closes; false with no candidate. */
  promote(mac: string): boolean;
  dropProbe(mac: string): void;
  /** Plain bytes into `mac`'s stream, base64. */
  write(mac: string, b64: string): void;
  /** Plain bytes into `mac`'s stream directly over JSI. */
  writeBytes?(mac: string, data: Uint8Array): void;
  /** Bytes `mac`'s stream put on the network since the last call, 0 at the first (undefined on a build from before it). */
  sent?(mac: string): Promise<number>;
  close(mac: string): void;
  /** U's public key (SEC1, base64). */
  key(): Promise<string>;
  /** U's signature over `mac`'s stream's handshake hash, with no prompt. */
  sign(mac: string): Promise<string>;
  /** The old U's (from before Face ID only at pairing): Face ID, throws when cancelled; null when there is none. */
  signOld(mac: string): Promise<string | null>;
  /**
   * U's fresh signature for one action, with no prompt: over this stream's handshake hash, the Mac's nonce, the three
   * names the challenge gave, and `argv`, the command's JSON exactly as it is sent.
   */
  act(mac: string, nonce: string, session: string, request: string, action: string, argv: string): Promise<string>;
  /** Keeps the Mac `mac`'s stream paired with; returns its key. */
  save(mac: string, name: string, device: string, addresses: string[]): Promise<string>;
  macs(): Promise<Mac[]>;
  /** The typed code's offer at the first relay ("ws(s)://host") that holds it: the Mac's Noise key `m` and a pass. */
  find(relays: string[], code: string): Promise<(Pass & { m: string }) | null>;
  /** Keeps `hello`'s pass with its Mac; null drops it. */
  relay(pk: string, pass: Pass | null): Promise<void>;
  /** Replaces the addresses kept with its Mac. */
  addresses(pk: string, addresses: string[]): Promise<void>;
  forget(pk: string): Promise<void>;
  /** Hardware-decoded H.264/PNG frame into native SimView (VideoToolbox AVSampleBufferDisplayLayer). */
  simFrame?(watch: string, codec: "h264" | "png", b64: string, rot: number, turn: number): void;
  simReset?(watch: string): void;
  /** Low-latency native PCM16 audio playback for live computer browser tabs. */
  tabAudioFeed?(b64: string, sampleRate: number, channels: number): void;
  tabAudioMute?(muted: boolean): void;
  tabAudioStop?(): void;
  /** On-device Apple Speech dictation. */
  speechSupported?(): boolean;
  speechStart?(): Promise<{ ok: boolean; onDevice?: boolean; error?: string }>;
  speechStop?(): void;
  speechCancel?(): void;
  setImagePasteEnabled?(enabled: boolean): void;
}

export const SimView = requireNativeViewManager("Link") as ComponentType<
  ViewProps & {
    watch: string;
    onNeedKeyframe?: () => void;
  }
>;

export default requireNativeModule<Link>("Link");
