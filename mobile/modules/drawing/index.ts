import { requireNativeViewManager } from "expo-modules-core";
import type { ComponentType, Ref } from "react";
import type { ViewProps } from "react-native";

/** Hands the page one message, as JSON. */
export type DrawingHandle = { tell(message: string): Promise<void> };

/** One drawing's page, sealed (ios/DrawingView.swift). Alive only near the screen: each time it's back it says `ready` again. */
export const DrawingView = requireNativeViewManager("Drawing") as ComponentType<
  ViewProps & {
    ref?: Ref<DrawingHandle>;
    page: string;
    /** What was filled in when it's first shown; from then on the view keeps it itself. */
    kept: string;
    /** A mockup design's address after its `#`: it may then load over https, but from nothing on this phone or its network. */
    design?: string;
    /** False for one that waits out of sight beside the one shown: those shown stay alive first. */
    shown?: boolean;
    /** The places of one design have the same: they share its page, which stays alive for the next for a while. */
    share?: string;
    /** Played: it has the whole screen, and scrolls in itself. */
    whole?: boolean;
    /** What the page said, as JSON, not checked. `back`: said before it came to this place. */
    onSaid: (event: { nativeEvent: { said: string; back?: boolean } }) => void;
    /** The user is in a field `top` down the page. */
    onField: (event: { nativeEvent: { top: number; height: number } }) => void;
    /** A `design` wider than the view: how wide, and how far it's scrolled sideways. Both 0 once it fits. */
    onSide?: (event: { nativeEvent: { x: number; width: number } }) => void;
    /** A `whole` one was pulled down from its top. */
    onPull?: () => void;
    /** A `whole` one's page has painted here, each time it comes to be the one `shown`. */
    onPainted?: () => void;
    /** It never started, or iOS keeps ending it. */
    onSilent: () => void;
  }
>;
