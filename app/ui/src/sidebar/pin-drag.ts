import type { DragEvent } from "react";

import { PULL_PREFS } from "../../../shared/live-folders";
import { type Pin, type Place, findPin, newPinId } from "../../../shared/pins";
import { view } from "../daemon";
import { FOLDER_DRAG, heldFolder, leaveGroup } from "./drop";
import { spaceHere } from "./here";
import { materializeAutoPulls } from "./live-pulls";
import { land } from "./motion";
import { orderPins, pinPlace, unpin } from "./pin-store";
import { held, PIN_DRAG, ROW_DRAG } from "./row";
import { moveFolder, useSpaces } from "./spaces";
import { useTileDrag } from "./tile-drag";

// The favorites grid's drags (pins.tsx's tiles): a tile moved, a chat or live folder brought in, one taken out.

// The tiles that stand for something in a space, which a drag out of the grid onto its list stops being favorites.
const OUT = new Set<Pin["kind"]>(["session", "folder"]);
/** The tile held while it can be dragged out: its pin's id, else "", its row in the space showing, and folder id if a live folder. */
const heldPin = { id: "", home: "", folder: "" };

/** A space's list's part in a tile's drag out: a chat or live folder tile let go there stops being a favorite, and lands on its row. */
export const pinOut = {
  onDragOver: (event: DragEvent) => {
    if (!heldPin.id || !event.dataTransfer.types.includes(PIN_DRAG)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  },
  onDrop: (event: DragEvent) => {
    if (!heldPin.id || !event.dataTransfer.types.includes(PIN_DRAG)) return;
    event.preventDefault();
    const here = spaceHere();
    if (heldPin.folder && here) {
      const folder = view.folders?.find((each) => each.id === heldPin.folder);
      if (folder?.live?.kind === "pulls" && folder.space !== here) {
        void moveFolder(folder.id, { space: here, project: null, parent: null, place: Date.now() });
      }
    }
    unpin(heldPin.id);
    const home = heldPin.home;
    land(() => document.querySelector<HTMLElement>(home), event);
    heldPin.id = "";
    heldPin.folder = "";
  },
};

/**
 * A tile dragged to its place among them (tile-drag.ts). A chat or live folder held over the grid comes in the same
 * way, a new tile or its own lifted; one of the grid's own of those held off the grid leaves its slot.
 */
export function usePinDrag(pins: Pin[]) {
  const spaces = useSpaces();

  // What's held, as a place a tile could stand for. Plain folders and projects never become tiles.
  const heldPlace = (types: readonly string[]): Place | null => {
    if (types.includes(ROW_DRAG)) {
      const row = view.rows?.find((each) => each.id === held.id);
      return row ? { kind: "session", session: row.id, label: row.title } : null;
    }
    if (types.includes(FOLDER_DRAG)) {
      if (heldFolder.autoSpace) return { kind: "folder", folder: heldFolder.id, label: "Pull requests" };
      const folder = spaces.folders.find((each) => each.id === heldFolder.id && each.live);
      return folder ? { kind: "folder", folder: folder.id, label: folder.name } : null;
    }
    return null;
  };

  const drag = useTileDrag(
    pins,
    PIN_DRAG,
    (ids, brought) => {
      if (brought?.kind === "folder" && heldFolder.autoSpace) {
        const autoSpace = heldFolder.autoSpace;
        const { id, ...place } = brought;
        heldFolder.autoSpace = "";
        const prefs = spaces.pullPrefs[autoSpace] ?? PULL_PREFS;
        void materializeAutoPulls(autoSpace, prefs, brought.folder).then((ok) => ok && (pinPlace(place as Place, id), orderPins(ids)));
        return;
      }
      if (brought) {
        const { id, ...place } = brought;
        pinPlace(place as Place, id);
      }
      orderPins(ids);
    },
    {
      bring: (types) => {
        const place = heldPlace(types);
        const own = place && findPin(pins, place);
        if (own) return { id: own.id, at: pins.indexOf(own) };
        const id = newPinId();
        return place && { id, at: pins.length, item: { ...place, id } as Pin };
      },
      leaves: (pin) => OUT.has(pin.kind),
      hold: (pin) => {
        heldPin.id = pin && OUT.has(pin.kind) ? pin.id : "";
        held.id = pin?.kind === "session" ? pin.session : "";
        heldPin.folder = pin?.kind === "folder" ? pin.folder : "";
        const row = pin?.kind === "session" ? `[data-row-id="${CSS.escape(pin.session)}"]` : pin?.kind === "folder" ? `[data-folder-id="${CSS.escape(pin.folder)}"] [data-nav-row]` : "";
        heldPin.home = row && `[data-sidebar="sidebar"] [data-space-active] ${row}`;
      },
    },
  );
  const onDrop = (event: DragEvent) => {
    drag.zone.onDrop(event);
    // A chat leaves its group, its tile new or there already.
    leaveGroup(event.dataTransfer.getData(ROW_DRAG));
  };
  return { ...drag, zone: { ...drag.zone, onDrop } };
}
