import { requireNativeViewManager } from "expo-modules-core";
import type { ComponentType, Ref } from "react";
import type { ViewProps } from "react-native";

/** Hands the page one message, as JSON. */
export type DrawingHandle = { tell(message: string): Promise<void>; };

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
    onField?: (event: { nativeEvent: { top: number; height: number } }) => void;
    /** A `whole` one's taps come to `onSpot`, not to the page. */
    commenting?: boolean;
    /** Where the user tapped, in the page's pixels. */
    onSpot?: (event: { nativeEvent: { x: number; y: number } }) => void;
    /** A `whole` one: where the page's corner is in the view, how large it shows, and its size in its own pixels. */
    onView?: (event: { nativeEvent: Camera & { w: number; h: number } }) => void;
    /** A `whole` one was pulled down from its top. */
    onPull?: () => void;
    /** A `whole` one's page has painted here, each time it comes to be the one `shown`. */
    onPainted?: () => void;
    /** It never started, or iOS keeps ending it. */
    onSilent: () => void;
  }
>;

/** Where a corner is on the screen, and how large what's from there shows. */
export type Camera = { x: number; y: number; z: number };
export type CanvasHandle = { go(x: number, y: number, z: number, animated: boolean): Promise<void> };

/** An endless canvas (ios/CanvasView.swift). Its first child moves and zooms, taking no touches; its second stays over it, at the screen's size. */
export const CanvasView = requireNativeViewManager("Drawing", "Canvas") as ComponentType<
  ViewProps & {
    ref?: Ref<CanvasHandle>;
    /** The first child's, as laid out. */
    size: [number, number];
    /** Its first camera: x, y and z. It rests there once it has its size. */
    start: [number, number, number];
    /** The colour of the ground's dots. */
    dots: string;
    onMove: (event: { nativeEvent: Camera }) => void;
    /** It came to rest; `user`: moved there by hand. */
    onRest: (event: { nativeEvent: Camera & { user: boolean } }) => void;
    /** A tap between what stands over it, on the first child. The second of two comes `twice`, after one as the first. */
    onTap: (event: { nativeEvent: { x: number; y: number; twice: boolean } }) => void;
  }
>;
