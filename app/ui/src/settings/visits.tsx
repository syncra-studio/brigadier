import { useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { TitlebarTips } from "../components/tooltip";
import { ArrowLeft, ArrowRight } from "../icons";

/** A dialog's own Back and Forward, the titlebar's look: through the places `here` was while it's been open; `go` shows one again. */
export function Visits<T>({ here, go }: { here: T; go: (to: T) => void }) {
  const place = JSON.stringify(here);
  const [{ places, at }, set] = useState({ places: [place], at: 0 });
  // Somewhere new: it follows this place, and what was ahead goes.
  if (places[at] !== place) set({ places: [...places.slice(0, at + 1), place], at: at + 1 });
  const step = (by: number) => {
    set({ places, at: at + by });
    go(JSON.parse(places[at + by]!) as T);
  };
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <TitlebarTips>
        <TooltipIconButton look="strip" tooltip="Back" disabled={at === 0} onClick={() => step(-1)}>
          <ArrowLeft />
        </TooltipIconButton>
        <TooltipIconButton look="strip" tooltip="Forward" disabled={at === places.length - 1} onClick={() => step(1)}>
          <ArrowRight />
        </TooltipIconButton>
      </TitlebarTips>
    </div>
  );
}
