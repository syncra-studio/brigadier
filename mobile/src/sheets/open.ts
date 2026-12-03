// The open thread's sheet, apart from the sheets themselves so a row can open one without importing them all.
import type { Draft } from "../../../app/shared/draft";
import type { Pr } from "../../../app/shared/rows";
import { store } from "../../../app/shared/store";
import type { Power } from "../powers/powers";
import type { Lost } from "../rewind/Rewind";
import type { File, Scope } from "./Changes";

export type Open =
  | { kind: "changes"; file?: File; scope?: Scope }
  | { kind: "file"; path: string; shut?: boolean }
  | { kind: "notes"; note?: string }
  | { kind: "files"; file?: string; mac?: string }
  | { kind: "background" | "plan" | "sites" }
  | { kind: "site"; url: string; list?: boolean }
  | { kind: "screen"; tab: string }
  | { kind: "shell"; cmd: string; command: string }
  | { kind: "terminals" }
  | { kind: "terminal"; tab: string; name: string; start?: string[] }
  | { kind: "rewind"; cid: string; text: string; draft?: Draft | null; lost?: Lost }
  | { kind: "fork"; at?: string }
  | { kind: "prs" | "pr-attach" | "pr-create" | "sources" }
  | { kind: "pr"; pr: Pr }
  | { kind: "pr-sign" | "pr-force"; power: Power }
  | { kind: "mockup"; worker: string }
  | { kind: "workers"; agent?: string; worker?: string }
  | { kind: "menu" | "rewinds" };
/** The sheet open over session `id`'s thread. */
export const sheet = store<(Open & { id: string }) | null>(null);
