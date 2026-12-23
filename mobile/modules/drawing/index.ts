import { requireNativeViewManager } from "expo-modules-core";
import type { ComponentType, Ref } from "react";
import type { ViewProps } from "react-native";

/** `measureInWindow` is React Native's own; `tell` hands the page one message, as JSON. */
export type DrawingHandle = { tell(message: string): Promise<void>; measureInWindow(done: (x: number, y: number, width: number, height: number) => void): void };

/** One drawing's page, sealed (ios/DrawingView.swift). Alive only near the screen: each time it's back it says `ready` again. */
export const DrawingView = requireNativeViewManager("Drawing") as ComponentType<
  ViewProps & {
    ref?: Ref<DrawingHandle>;
    page: string;
    /** What was filled in when it's first shown; from then on the view keeps it itself. */
    kept: string;
    /** What the page said, as JSON, not checked. */
    onSaid: (event: { nativeEvent: { said: string } }) => void;
    /** The user is in a field `top` down the page. */
    onField: (event: { nativeEvent: { top: number; height: number } }) => void;
    /** It never started, or iOS keeps ending it. */
    onSilent: () => void;
  }
>;
