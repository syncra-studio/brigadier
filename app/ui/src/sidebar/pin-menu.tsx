import { PIN_WORDS, type Place, findPin } from "../../../shared/pins";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenuItem } from "../components/menu";
import { Star, StarFilled } from "../icons/composer";
import { togglePin, usePins } from "./pin-store";

// Apart from pins.tsx so the menus that offer it (a session row's, a tab's) don't pull the sidebar into their imports.
/** "Add to favorites", or "Remove from favorites" once it is: the entry each menu that offers pinning shows. */
export function PinMenuItem({ place }: { place: Place }) {
  const pinned = findPin(usePins(), place);
  return (
    <DropdownMenuItem onClick={() => togglePin(place)}>
      {pinned ? <StarFilled /> : <Star />}
      {pinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites}
    </DropdownMenuItem>
  );
}

/** The same as a star on the place's own page. */
export function PinButton({ place }: { place: Place }) {
  const pinned = findPin(usePins(), place);
  return (
    <TooltipIconButton tooltip={pinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites} pressed={!!pinned} onClick={() => togglePin(place)}>
      {pinned ? <StarFilled aria-hidden /> : <Star aria-hidden />}
    </TooltipIconButton>
  );
}
