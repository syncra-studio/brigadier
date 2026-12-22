import { type RefObject, useEffect } from "react";

import { OVERLAYS } from "../components/composer/decision-parts";

// The New tab in front has the keyboard in its address field, or takes it on the first character or ⌘V, as the chat composer does.
export function useNewTabKeyboard(on: boolean, field: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    if (!on) return;
    const elsewhere = () => document.activeElement?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [data-own-keys]") || document.querySelector(OVERLAYS);
    if (!elsewhere()) field.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      const paste = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "v";
      const char = event.key.length === 1 && event.key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey;
      if ((char || paste) && !event.defaultPrevented && !event.isComposing && !elsewhere()) field.current?.focus();
    };
    addEventListener("keydown", onKeyDown, true);
    return () => removeEventListener("keydown", onKeyDown, true);
  }, [on, field]);
}
