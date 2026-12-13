import { PIN_WORDS, type Place, findPin } from "../../../shared/pins";
import { DropdownMenuItem } from "../components/menu";
import { Pin, Unpin } from "../icons";
import { togglePin, usePins } from "./pin-store";

// Apart from pins.tsx so the menus that offer it (a session row's, a tab's) don't pull the sidebar into their imports.
/** "Add to favorites", or "Remove from favorites" once it is: the entry each menu that offers pinning shows. */
export function PinMenuItem({ place }: { place: Place }) {
  const pinned = findPin(usePins(), place);
  return (
    <DropdownMenuItem onClick={() => togglePin(place)}>
      {pinned ? <Unpin /> : <Pin />}
      {pinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites}
    </DropdownMenuItem>
  );
}
