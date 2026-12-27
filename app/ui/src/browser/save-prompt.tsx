import { type RefObject, useEffect, useState } from "react";

import { Button } from "../components/button";
import { Popover, PopoverContent } from "../components/popover";
import { showToast } from "../components/toast";
import { Key } from "../icons";
import { errorText } from "../onboarding/api";
import { useBrowserFind } from "./find";
import { followLayout } from "./follow";
import { answerOffer, type OfferAnswer, type SaveOffer, useSaveOffer } from "./login-offers";
import { useAgentHoldsAny } from "./overlay";
import { usePasskeyAsk } from "./passkeys";

/** A click meant for the page must not land on a card that just came up under it. */
const ARM_MS = 500;
/** 12px in from the page area's top end corner. */
export const INSET = 12;
/** The find bar has the same corner: under it, this far down. */
const UNDER_FIND = 52;

/** Whether `anchor`, a tab's page, is on screen now, followed while `on`. */
export function usePageVisible(anchor: RefObject<HTMLElement | null>, on: boolean): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!on) return;
    return followLayout(
      () => [anchor.current],
      () => {
        const element = anchor.current;
        const box = element && !element.closest("[inert]") ? element.getBoundingClientRect() : null;
        setVisible(box !== null && box.width > 0 && box.height > 0);
      },
    );
  }, [anchor, on]);
  return visible;
}

function Prompt({ tab, offer, anchor }: { tab: string; offer: SaveOffer; anchor: RefObject<HTMLElement | null> }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  const finding = useBrowserFind(tab).open;
  const update = offer.itemId !== undefined;
  const answer = (choice: OfferAnswer) => {
    setArmed(false);
    answerOffer(offer, choice).then(
      () => choice === "save" && showToast(update ? "Password updated in Brigadier Vault" : "Saved to Brigadier Vault"),
      (cause: unknown) => {
        setArmed(true);
        showToast(errorText(cause), { tone: "error" });
      },
    );
  };
  return (
    <PopoverContent
      anchor={anchor}
      side="bottom"
      align="end"
      sideOffset={({ anchor: box }) => INSET - box.height + (finding ? UNDER_FIND : 0)}
      alignOffset={INSET}
      data-slot="save-password-prompt"
      aria-label={update ? `Update password for ${offer.site}?` : `Save password for ${offer.site}?`}
      // Not a menu: the page stays live around it.
      data-above-page
      padded={false}
      initialFocus={false}
      className="flex w-84 flex-col gap-3 p-4"
    >
      <div className="flex items-start gap-2.5">
        <Key aria-hidden className="mt-0.5 size-icon-md shrink-0 text-quiet-foreground" />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium">{update ? "Update this password?" : "Save this password?"}</span>
          <span className="truncate text-xs text-quiet-foreground" title={offer.username || undefined}>
            {offer.username ? `${offer.username} on ${offer.site}` : offer.site}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-end gap-1.5">
        {!update && (
          <Button size="sm" variant="ghost" className="me-auto" disabled={!armed} onClick={() => answer("never")}>
            Never for this site
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={!armed} onClick={() => answer("notNow")}>
          Not now
        </Button>
        <Button size="sm" disabled={!armed} onClick={() => answer("save")}>
          {update ? "Update" : "Save"}
        </Button>
      </div>
    </PopoverContent>
  );
}

/**
 * "Save this password?" in the top end corner of `anchor`, a tab's page, after the user's own sign-in there. The page
 * stays live around it, it goes only when answered or run out (main's browser/browserLogins.ts), and it waits out of
 * sight while an agent holds the tab or the page doesn't show.
 */
export function SavePrompt({ tab, anchor }: { tab: string; anchor: RefObject<HTMLElement | null> }) {
  const offer = useSaveOffer(tab);
  const held = useAgentHoldsAny([tab]);
  // A passkey's card has the same corner and can't wait, so it goes first.
  const passkey = usePasskeyAsk(tab);
  const shown = offer !== undefined && !held && !passkey;
  const visible = usePageVisible(anchor, shown);
  if (!shown) return null;
  return (
    <Popover open={visible} onOpenChange={() => {}}>
      <Prompt key={offer.id} tab={tab} offer={offer} anchor={anchor} />
    </Popover>
  );
}
