import type { TextStyle } from "react-native";

/** The desktop's theme tokens (app/ui/src/theme.css `@theme static`) by kind, under their names less the kind. */
declare const theme: {
  color: Record<string, string>;
  /** px; a viewport-relative one (25dvh, min(…)) is a string the phone works out from its window. */
  spacing: Record<string, number>;
  radius: Record<string, number>;
  container: Record<string, number>;
  blur: Record<string, number>;
  text: Record<string, { fontSize: number; lineHeight?: number }>;
  font: Record<string, string[]>;
  fontWeight: Record<string, NonNullable<TextStyle["fontWeight"]>>;
  shadow: Record<string, string>;
  opacity: Record<string, number>;
  leading: Record<string, number>;
  /** em: times the text's size. */
  tracking: Record<string, number>;
  /** ms. */
  duration: Record<string, number>;
  ease: Record<string, string>;
  scale: Record<string, number>;
  /** A code card's highlight.js selector ("hljs-title.class_") and its colour and fill (thread/code.css). */
  syntax: Record<string, { color?: string; backgroundColor?: string }>;
  /** A diagram's colour by pele's variable (`--pele-bg`), its token lowered (thread/code.css `.diagram`). */
  diagram: Record<string, string>;
  /** What a drawing's page is made with: its look, the kit's script, the one for a page still being written, and the text sizes by variable (`--text-sm`), in rem. */
  draw: { css: string; js: string; live: string; text: Record<string, string> };
};
export default theme;
