// Require Face ID [phone-polish D40]: off by default, a choice of this phone's own (kept in its own file). When on,
// Brigadier is covered and asks Face ID (or the passcode) when it opens and when it comes back from the background.
// The phone's key still signs every action with no prompt.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { File, Paths } from "expo-file-system";
import { store } from "../../app/shared/store";
import { BrigadierMark } from "../../app/ui/src/onboarding/mark";
import { DialogButton } from "./Button";
import Link from "../modules/link";
import { color } from "./theme";

const file = new File(Paths.document, "face-id.json");

export const faceId = store<boolean>((() => {
  try {
    return file.exists && JSON.parse(file.textSync()) === true;
  } catch {
    return false;
  }
})());
// A write that fails (a full disk) keeps the choice for this run only, never a throw inside the store's set.
faceId.subscribe(() => {
  try {
    file.write(JSON.stringify(faceId.get()));
  } catch (e) {
    console.warn("face id:", e);
  }
});

/** The switch's words, from this phone's hardware [D178]. */
export const requireWords = `Require ${Link.biometry ?? "Face ID"}`;

/** Turns it on only once Face ID has passed, so it is known to work here; off with no prompt. */
export const requireFaceId = (on: boolean) => (on ? void Link.unlock(requireWords).then((ok) => ok && faceId.set(true)) : faceId.set(false));

/** Whether the cover is up: a sheet presented over the app (pairing's) hides while it is, as the cover can't be over it. */
export const locked = store(faceId.get());
const setLocked = locked.set;

/** The cover over everything while locked. */
export function Lock() {
  const isLocked = useSyncExternalStore(locked.subscribe, locked.get);
  const armed = useSyncExternalStore(faceId.subscribe, faceId.get);
  const [back, setBack] = useState(0);
  const away = useRef(false);
  const asking = useRef(false);
  const ask = async () => {
    if (asking.current) return;
    asking.current = true;
    try {
      if (await Link.unlock("Unlock Brigadier")) setLocked(false);
    } finally {
      asking.current = false;
    }
  };
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background" && faceId.get()) ((away.current = true), setLocked(true));
      // Only after the background: Face ID's own sheet makes the app inactive and active again, and a cancel must not ask again.
      if (state === "active" && away.current) ((away.current = false), setBack((n) => n + 1));
    });
    const tap = Link.addListener("unlockTap", () => void ask());
    return () => (sub.remove(), tap.remove());
  }, []);
  // The native cover is over sheets and alerts this one can't be over; this one stays for a build without it [D190].
  useEffect(() => Link.cover?.(isLocked, armed), [isLocked, armed]);
  useEffect(() => void (isLocked && AppState.currentState === "active" && ask()), [isLocked, back]);
  if (!isLocked) return null;
  return (
    <View style={st.cover}>
      <BrigadierMark width={56} height={56} color={color.foreground} />
      <Text style={st.words}>Brigadier is locked</Text>
      <DialogButton title="Unlock" variant="soft" onPress={() => void ask()} />
    </View>
  );
}

const st = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, backgroundColor: color.background, alignItems: "center", justifyContent: "center", gap: 20 },
  words: { fontSize: 15, color: color.mutedForeground },
});
