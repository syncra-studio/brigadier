// The open thread's sheet, apart from the sheets themselves so a row can open one without importing them all.
import type { Draft } from "../../../app/shared/draft";
import type { Pr } from "../../../app/shared/rows";
import type { PageSource } from "../../../app/shared/session/sources";
import { store } from "../../../app/shared/store";
import type { Power } from "../powers/powers";
import type { Lost } from "../rewind/Rewind";
import type { File, Scope } from "./Changes";

export type Open =
  | { kind: "changes"; file?: File; scope?: Scope; fromTabs?: boolean }
  | { kind: "file"; path: string; line?: number; shut?: boolean; fromTabs?: boolean }
  | { kind: "notes"; note?: string; fromTabs?: boolean }
  | { kind: "files"; file?: string; at?: string; mac?: string; fromTabs?: boolean }
  | { kind: "background" | "plan" | "terminals" | "prs" | "actions"; fromTabs?: boolean }
  | { kind: "sources"; reply?: readonly PageSource[]; fromTabs?: boolean }
  | { kind: "tabs" | "servers" }
  | { kind: "screen"; tab: string }
  | { kind: "device"; device?: string; tab?: string; fromTabs?: boolean }
  | { kind: "shell"; cmd: string; command: string }
  | { kind: "terminal"; tab: string; name: string; start?: string[]; fromTabs?: boolean }
  | { kind: "rewind"; cid: string; text: string; draft?: Draft | null; lost?: Lost; fromTabs?: boolean }
  | { kind: "fork"; at?: string }
  | { kind: "pr-attach" | "pr-create"; fromTabs?: boolean }
  | { kind: "pr"; pr: Pr; fromTabs?: boolean; fromPrs?: boolean }
  | { kind: "pr-sign" | "pr-force"; power: Power; fromTabs?: boolean }
  | { kind: "board"; feature?: number; round?: number; fromTabs?: boolean }
  | { kind: "attachment"; file: { id: string; name: string; mime: string }; fromTabs?: boolean }
  | { kind: "workers"; agent?: string; worker?: string; fromTabs?: boolean }
  | { kind: "menu" | "rewinds" };
/** The sheet open over session `id`'s thread. */
export const sheet = store<(Open & { id: string }) | null>(null);
