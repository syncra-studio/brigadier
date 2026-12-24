// Each live view belongs to the computer it opened on. A quiet reconnect can keep the list
// looking ready the entire time, while its watch has to be made on a new, signed-in stream.
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { linkOf, macNow, onClosed, onMoved } from "../link";

export function useLiveStream(video = true) {
  const [link] = useState(() => linkOf(macNow()));
  const [stream, setStream] = useState(-1);
  useEffect(() => {
    let generation = 0;
    let hidden = video && AppState.currentState === "background";
    const follow = async () => {
      const mine = ++generation;
      setStream(-1);
      while (mine === generation && !hidden && macNow() === link.pk) {
        if (await link.ready()) {
          if (mine === generation && link.streamNow() >= 0) setStream(link.streamNow());
          return;
        }
      }
    };
    const offClosed = onClosed(follow);
    const offMoved = onMoved(follow);
    const app = video && AppState.addEventListener("change", (state) => {
      if (state === "inactive" || hidden === (state === "background")) return;
      hidden = state === "background";
      void follow();
    });
    void follow();
    return () => {
      generation++;
      offClosed();
      offMoved();
      if (app) app.remove();
    };
  }, [link, video]);
  return { link, stream };
}
