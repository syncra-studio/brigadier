import { KeyboardEvents, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { makeMutable, useAnimatedReaction, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useLayoutEffect, useRef } from "react";

let heldSheets = 0;
/**
 * How many sheets are up or sliding away, on the UI thread. iOS takes the keyboard down at once as one comes up and
 * brings it back as it goes, so the thread and composer under it hold where they are meanwhile (thread/Thread.tsx).
 */
export const sheetHeld = makeMutable(0);

/** The keyboard's current position, held while a sheet has focus. */
export function useHeldKeyboard(lift: number) {
  const { height, progress } = useReanimatedKeyboardAnimation();
  const at = useSharedValue({ shift: 0, progress: 0 });
  useAnimatedReaction(
    () => sheetHeld.value === 0 ? { shift: height.value + progress.value * lift, progress: progress.value } : null,
    (position) => { if (position !== null) at.value = position; },
  );
  const ride = useAnimatedStyle(() => ({ transform: [{ translateY: at.value.shift }] }));
  return { at, ride };
}

// The keyboard between its will and did show or hide.
let keyboardMoving = false;
for (const name of ["keyboardWillShow", "keyboardWillHide"] as const) KeyboardEvents.addListener(name, () => (keyboardMoving = true));
for (const name of ["keyboardDidShow", "keyboardDidHide"] as const) KeyboardEvents.addListener(name, () => (keyboardMoving = false));

function holdSheet() {
  let released = false;
  sheetHeld.value = ++heldSheets;
  const letGo = () => {
    heldSheets = Math.max(0, heldSheets - 1);
    sheetHeld.value = heldSheets;
  };
  return () => {
    if (released) return;
    released = true;
    if (!keyboardMoving) return letGo();
    // iOS brings the keyboard back as the sheet goes: let go once it's up, or the chat takes its padding from half-way and jumps.
    const done = () => (clearTimeout(late), subs.forEach((sub) => sub.remove()), letGo());
    const subs = (["keyboardDidShow", "keyboardDidHide"] as const).map((name) => KeyboardEvents.addListener(name, done));
    const late = setTimeout(done, 1000);
  };
}

/** A system picker presents outside React's sheet tree. */
export async function withSheetHold<T>(show: () => Promise<T>): Promise<T> {
  const release = holdSheet();
  try {
    return await show();
  } finally {
    release();
  }
}

/** Hold the thread and composer from presentation until the sheet has dismissed. */
export function useSheetHold(shown = true) {
  const held = useRef<(() => void) | null>(null);
  const release = () => {
    held.current?.();
    held.current = null;
  };
  useLayoutEffect(() => { if (shown) held.current ??= holdSheet(); }, [shown]);
  useLayoutEffect(() => release, []);
  return release;
}
