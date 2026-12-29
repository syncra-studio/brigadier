import { useState } from "react";

import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Spinner } from "../icons";
import { Camera } from "../icons/browser";
import { Cursor } from "../icons/settings";
import { useBrowserDev } from "./dev";
import { failed, screenshot, togglePick } from "./pick";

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

/** The toolbar's Pick: on, the page takes picks for the chat until pressed again or Esc. */
export function BrowserPickButton({ id, ready }: { id: string; ready: boolean }) {
  const { picking } = useBrowserDev(id);
  return (
    <TooltipIconButton
      tooltip={picking ? "Stop picking" : "Pick elements for the chat"}
      shortcut={picking ? "Esc" : undefined}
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
