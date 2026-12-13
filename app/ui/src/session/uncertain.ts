import { useSyncExternalStore } from "react";

import { uncertainState } from "../../../shared/session/uncertain";

export { flagOf, type Going, loggedWhy, owned, startOutcome, UNCONFIRMED } from "../../../shared/session/uncertain";

/** This Mac's messages on their way (app/shared/session/uncertain.ts), under the key they've always had. */
export const uncertain = uncertainState("brigadier.uncertain.");
addEventListener("storage", (event) => event.key?.startsWith("brigadier.uncertain.") && uncertain.reread(event.key.slice("brigadier.uncertain.".length)));
export const { keptOf, forget, goingOf, heldChips, pruneUncertain } = uncertain;
export const useGoingOf = (session: string) => useSyncExternalStore(uncertain.subscribe, () => goingOf(session));
