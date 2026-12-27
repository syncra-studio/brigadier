// Where the minichats stand, kept while the app runs: how far each kind is pulled up, and one place along the foot for all.
import { useSyncExternalStore } from "react";

import { store } from "../../../shared/store";

/** Only its edge, a line, the message box, or the whole chat. */
export const SIZES = ["away", "line", "write", "chat"] as const;
export type Size = (typeof SIZES)[number];
/** What it floats over: the designs, one of them played, a note, or a web page. */
export type Over = "canvas" | "play" | "note" | "page";

/** `at`: along the foot, -1 its start, 0 the middle, 1 its end. */
const kept = store<{ at: number; sizes: Record<Over, Size> }>({ at: 0, sizes: { canvas: "line", play: "line", note: "line", page: "write" } });

export const useMinichatPlace = () => useSyncExternalStore(kept.subscribe, kept.get);
export const slideMinichat = (at: number) => kept.set({ ...kept.get(), at });
export const sizeMinichat = (over: Over, size: Size) => kept.set({ ...kept.get(), sizes: { ...kept.get().sizes, [over]: size } });
/** At least its message box, for a chat asked for by its shortcut or with something to say. */
export const raiseMinichat = (over: Over, least: "write" | "chat" = "write") => SIZES.indexOf(kept.get().sizes[over]) < SIZES.indexOf(least) && sizeMinichat(over, least);
