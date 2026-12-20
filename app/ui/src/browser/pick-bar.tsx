import { useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Segmented } from "../components/segmented";
import { Spinner } from "../icons";
import { Camera } from "../icons/browser";
import { Cursor } from "../icons/settings";
import { useChips } from "../panel/chips";
import { HOME } from "../shell/tab-store";
import { changeDev, type PickMode, useBrowserDev } from "./dev";
import { failed, pickOff, screenshot, togglePick } from "./pick";
import { Banner } from "./toolbar-parts";

/** The toolbar's Screenshot: what shows or the whole page, into the chat or copied. */
export function BrowserShotButton({ id, ready }: { id: string; ready: boolean }) {
  const [busy, setBusy] = useState(false);
  const take = (whole: boolean, copy: boolean) => {
    if (busy) return;
    setBusy(true);
    void screenshot(id, whole, copy)
      .catch((err) => failed(err, "shot"))
      .finally(() => setBusy(false));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger disabled={!ready || busy} render={<TooltipIconButton tooltip={busy ? "Capturing…" : "Screenshot"} size="icon-md" aria-busy={busy} className="shrink-0 rounded-capsule" />}>
        {busy ? <Spinner className="animate-spin" /> : <Camera />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-slot="browser-shot-menu" className="w-60">
        <DropdownMenuLabel variant="heading">Add to chat</DropdownMenuLabel>
        <DropdownMenuItem disabled={busy} onClick={() => take(false, false)}>Visible area</DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onClick={() => take(true, false)}>Whole page</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel variant="heading">Copy</DropdownMenuLabel>
        <DropdownMenuItem disabled={busy} onClick={() => take(false, true)}>Visible area</DropdownMenuItem>
        <DropdownMenuItem disabled={busy} onClick={() => take(true, true)}>Whole page</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The toolbar's Pick: on, the page takes picks for the chat until Done or Esc. */
export function BrowserPickButton({ id, ready }: { id: string; ready: boolean }) {
  const { picking } = useBrowserDev(id);
  return (
    <TooltipIconButton
      tooltip={picking ? "Stop picking" : "Pick elements for the chat"}
      size="icon-md"
      aria-pressed={picking}
      disabled={!ready}
      className={cx("shrink-0 rounded-capsule", picking && "bg-fill text-primary")}
      onClick={() => togglePick(id)}
    >
      <Cursor />
    </TooltipIconButton>
  );
}

const MODES: readonly { value: PickMode; label: string }[] = [
  { value: "comment", label: "Comment" },
  { value: "design", label: "Design" },
];

/** The strip while Pick is on: Comment or Design, what to do, how many picks wait in the chat from this tab, and Done. */
export function BrowserPickBar({ id, owner }: { id: string; owner: string }) {
  const { picking, mode } = useBrowserDev(id);
  const chips = useChips(owner.startsWith(HOME) ? HOME : owner);
  if (!picking) return null;
  const count = chips.filter((chip) => chip.kind === "pick" && chip.pick.tab === id).length;
  return (
    <Banner
      slot="browser-picking"
      text={
        <>
          {mode === "design" ? "Click an element to change its words and look live, then add the edit to the chat." : "Click an element or drag a box, then add a note. Each pick goes into the chat."}{" "}
          <span className="text-muted-foreground">Esc stops.</span>
        </>
      }
    >
      <span className="flex shrink-0">
        <Segmented label="Pick mode" value={mode} options={MODES} onChange={(next) => changeDev(id, { mode: next })} fill />
      </span>
      <span className="text-sm text-muted-foreground tabular-nums">{count === 1 ? "1 pick" : `${count} picks`}</span>
      <Button size="sm" onClick={() => pickOff(id)}>
        Done
      </Button>
    </Banner>
  );
}
