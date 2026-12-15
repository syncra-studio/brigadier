import { useState } from "react";

import type { SlashCommand } from "../components/composer/menus";
import { openSearch } from "../palette/palette";
import { askRename } from "../sidebar/actions";
import { type OwnCommand, ownRows, ownTyped } from "../../../shared/session/composer";
import { newChat } from "../home/start";
import { leavePlace } from "../sidebar/in-place";
import { askLevel } from "./level";
import { askModel } from "./model";
import { ServersDialog } from "./servers";

const ask = (target: EventTarget) => () => void target.dispatchEvent(new Event("ask"));

/**
 * Brigadier's own `/` rows in a chat, each opening its own control: the model menu (its efforts and Fast in it), the
 * permission menu, the rename form, the chat's servers, search to open another chat [D54]. `/compact` stays the
 * agent's own row, `/new` the composer's.
 */
export function useOwnCommands(owner: string, on: boolean) {
  const [servers, setServers] = useState(false);
  const runs: Record<OwnCommand, () => void> = {
    model: ask(askModel),
    effort: ask(askModel),
    fast: ask(askModel),
    permissions: ask(askLevel),
    rename: ask(askRename),
    mcp: () => setServers(true),
    resume: openSearch,
  };
  const rows: (SlashCommand & { run: () => void })[] = on ? ownRows().map((row) => ({ ...row, run: runs[row.id.slice("own:".length) as OwnCommand] })) : [];
  const dialog = on && <ServersDialog owner={owner} open={servers} onClose={() => setServers(false)} />;
  /** One typed and sent without picking it runs here: the words after it, which stay in the field; null, none. */
  const typed = (parts: readonly unknown[]) => {
    const own = on ? ownTyped(parts) : null;
    if (own) (own.name === "new" ? () => (leavePlace(), newChat()) : runs[own.name])();
    return own?.rest ?? null;
  };
  return { rows, dialog, typed };
}
