import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Camera } from "../icons/browser";
import { Cursor } from "../icons/settings";
import { useChips } from "../panel/chips";
import { HOME } from "../shell/tab-store";
import { useBrowserDev } from "./dev";
import { failed, pickOff, screenshot, togglePick } from "./pick";
import { Banner } from "./toolbar-parts";

/** Shown only once there is a page to act on; the rest of the toolbar makes way, as for the developer button. */
function Slot({ ready, children }: { ready: boolean; children: React.ReactNode }) {
  return (
    <span inert={!ready} data-gone={!ready || undefined} className={cx("makes-way flex shrink-0", ready ? "w-auto" : "-ms-1.5 w-0")}>
      {children}
    </span>
  );
}

/** The toolbar's Screenshot: what shows or the whole page, into the chat or copied. */
export function BrowserShotButton({ id, ready }: { id: string; ready: boolean }) {
  const take = (whole: boolean, copy: boolean) => void screenshot(id, whole, copy).catch(failed);
  return (
    <Slot ready={ready}>
      <DropdownMenu>
        <DropdownMenuTrigger disabled={!ready} render={<TooltipIconButton tooltip="Screenshot" size="icon-md" className="shrink-0 rounded-capsule" />}>
          <Camera />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-slot="browser-shot-menu" className="w-60">
          <DropdownMenuLabel variant="heading">Add to chat</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => take(false, false)}>Visible area</DropdownMenuItem>
          <DropdownMenuItem onClick={() => take(true, false)}>Whole page</DropdownMenuItem>
          <DropdownMenuSeparator className="mx-2" />
          <DropdownMenuLabel variant="heading">Copy</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => take(false, true)}>Visible area</DropdownMenuItem>
          <DropdownMenuItem onClick={() => take(true, true)}>Whole page</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </Slot>
  );
}

/** The toolbar's Pick: on, the page takes picks for the chat until Done or Esc. */
export function BrowserPickButton({ id, ready }: { id: string; ready: boolean }) {
  const { picking } = useBrowserDev(id);
  return (
    <Slot ready={ready}>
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
    </Slot>
  );
}

/** The strip while Pick is on: what to do, how many picks wait in the chat from this tab, and Done. */
export function BrowserPickBar({ id, owner }: { id: string; owner: string }) {
  const { picking } = useBrowserDev(id);
  const chips = useChips(owner.startsWith(HOME) ? HOME : owner);
  if (!picking) return null;
  const count = chips.filter((chip) => chip.kind === "pick" && chip.pick.tab === id).length;
  return (
    <Banner slot="browser-picking" text={<>Click an element or drag a box, then add a note. Each pick goes into the chat. <span className="text-muted-foreground">Esc stops.</span></>}>
      <span className="text-sm text-muted-foreground tabular-nums">{count === 1 ? "1 pick" : `${count} picks`}</span>
      <Button size="sm" onClick={() => pickOff(id)}>
        Done
      </Button>
    </Banner>
  );
}
