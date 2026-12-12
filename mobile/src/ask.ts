// Native action sheets, text prompts and confirms: Android can replace this file without changing the callers. A prompt
// or a confirm is the app's own glass sheet (Asks.tsx draws what's asked here) [D144 D150].
import { ActionSheetIOS } from "react-native";
import { store } from "../../app/shared/store";
import type { ComponentType } from "react";
import type { IconProps } from "../../app/ui/src/icons";
import type { ConfirmRow } from "./act/Confirm";
import { glass } from "./Glass";

/** What a confirm asks: its question, what it acts on and what changes, its one button. */
export type Asked = { title: string; body?: string; shown?: string; rows?: readonly ConfirmRow[]; note?: string; confirm: string; destructive?: boolean; /** Its button greyed: it can't go yet, as `body` says. */ disabled?: boolean };
/** What a picker offers: its rows' words, the one in use, each row's icon, a line under the list; `lines`, a detail under
 * each row; `more`, rows only a search shows, numbered on from `options`. */
export type Picking = { title: string; options: readonly string[]; selected?: number; Icon?: ComponentType<IconProps>; note?: string; lines?: readonly (string | undefined)[]; more?: readonly string[] };
type Ask = ({ kind: "menu"; title?: string; options: readonly string[]; done: (at: number | null) => void } & Options) | ({ kind: "pick"; done: (at: number | null) => void } & Picking) | { kind: "text"; title: string; initial?: string; message?: string; confirm?: string; done: (value: string | null) => void } | ({ kind: "confirm"; done: (ok: boolean) => void } & Asked);
/** The one prompt or confirm up (`id` tells one from the next); a new one cancels it. */
export const asking = store<(Ask & { id: number }) | null>(null);
let asked = 0;
const ask = (next: Ask) => {
  const was = asking.get();
  asking.set({ ...next, id: ++asked });
  if (was) was.kind === "confirm" ? was.done(false) : was.done(null);
};

type Options = { message?: string; destructiveButtonIndex?: number; disabledButtonIndices?: number[] };

/** An action menu: the option's original index, or null on Cancel. Pickers use `pick`. */
export function choose(title: string | undefined, options: string[], details: Options = {}): Promise<number | null> {
  // Where iOS has no Liquid Glass, the app's own menu sheet, not the grey action sheet [D156].
  if (!glass) return new Promise((done) => ask({ kind: "menu", title, options, ...details, done }));
  return new Promise((resolve) => ActionSheetIOS.showActionSheetWithOptions({
    ...details,
    title,
    options: [...options, "Cancel"],
    cancelButtonIndex: options.length,
  }, (at) => resolve(at === options.length ? null : at)));
}

/** The entered text (including empty), or null on cancel; `confirm`, its button, Save when none. */
export function askText(title: string, initial?: string, { message, confirm }: { message?: string; confirm?: string } = {}): Promise<string | null> {
  return new Promise((done) => ask({ kind: "text", title, initial, message, confirm, done }));
}

/** True once its button is tapped; false on ✕ or a drag down. */
export function confirm(asked: Asked): Promise<boolean> {
  return new Promise((done) => ask({ kind: "confirm", ...asked, done }));
}

/** A picker [D156]: the app's glass sheet, its rows with a ✓ on the one in use, a search over a long list. The picked
 * row's index, or null on ✕ or a drag down. */
export function pick(picking: Picking): Promise<number | null> {
  return new Promise((done) => ask({ kind: "pick", ...picking, done }));
}
