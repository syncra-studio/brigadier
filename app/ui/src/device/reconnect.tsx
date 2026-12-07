import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";

import { DEVICE_WORDS as W, type DeviceState } from "../../../shared/device";
import { handed, take, type Picture } from "./picture";

/* A live view's stream: on while the page shows it, and back by itself when it's lost. */

/** Whether the page is shown: a minimized window or hidden tab stops its streams (simulator.md "Load"). */
export function useShown() {
  const [shown, setShown] = useState(!document.hidden);
  useEffect(() => {
    const heard = () => setShown(!document.hidden);
    document.addEventListener("visibilitychange", heard);
    return () => document.removeEventListener("visibilitychange", heard);
  }, []);
  return shown;
}

/** Keep the last frame through one automatic retry. An input retry succeeds on the next accepted input. */
export function useReconnect(setState: Dispatch<SetStateAction<DeviceState>>, setAttempt: Dispatch<SetStateAction<number>>) {
  const again = useRef<"video" | "input" | null>(null);
  const lost = (what: "video" | "input", reason: string, retry = true) => {
    if (!retry || (again.current && (what === "video" || again.current === what))) {
      setState({ kind: what === "video" ? "helperFailed" : "inputFailed", reason });
      return;
    }
    again.current = what;
    setState({ kind: "reconnecting" });
    setAttempt((n) => n + 1);
  };
  return { again, lost };
}

/** Over the last frame while it reconnects. */
export function Reconnecting({ shown }: { shown: boolean }) {
  if (!shown) return null;
  return (
    <span role="status" className="pointer-events-none absolute start-1/2 top-2 -translate-x-1/2 rounded-capsule bg-popover px-2 py-0.5 text-xs text-foreground shadow-overlay">
      {W.reconnecting}
    </span>
  );
}

type Frame = { picture: Picture; rot: number; turn: number };

/** Carry the last frame when the device moves between views. Release it on device or connection changes. */
export function useFrameHandoff(
  id: string | undefined,
  daemon: unknown,
  device: string | undefined,
  booted: boolean | undefined,
  reconnecting: boolean,
  shown: RefObject<Omit<Frame, "picture"> & { picture?: Picture }>,
  again: RefObject<"video" | "input" | null>,
  setState: Dispatch<SetStateAction<DeviceState>>,
  show: (frame: Frame) => void,
) {
  const reset = () => {
    again.current = null;
    setState({ kind: "starting" });
    shown.current.picture?.close();
    shown.current = { rot: 0, turn: 0 };
  };
  useEffect(() => {
    const late = shown.current.picture ? undefined : take(id);
    if (!late) return;
    [shown.current.rot, shown.current.turn] = [late.rot, late.turn];
    setState((was) => was.kind === "starting" ? { kind: "live" } : was);
    show(late);
  }, []);
  useEffect(() => () => {
    const { picture, rot, turn } = shown.current;
    if (!picture || id === undefined) return;
    handed.get(id)?.picture.close();
    handed.set(id, { picture, rot, turn, at: performance.now() });
    shown.current = { rot: 0, turn: 0 };
  }, [id]);
  useEffect(() => reset, [daemon, device]);
  useEffect(() => {
    if (!booted && !reconnecting) reset();
  }, [booted, reconnecting]);
}
