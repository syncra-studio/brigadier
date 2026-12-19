// Brigadier's own `/` rows in a chat, as the desktop's session/own-commands.tsx: each opens its own control, never the
// CLI's text [D54]. The model sheet (its efforts and Fast in it), the + sheet's permission level, Rename, the chat's
// servers, and the chats list to open another. `/compact` stays the agent's own row, `/new` the composer's.
import { useNavigation } from "@react-navigation/native";
import type { Draft } from "../../../app/shared/draft";
import { typedChip } from "../../../app/shared/menus";
import { type OwnCommand, ownRows, ownTyped } from "../../../app/shared/session/composer";
import { rename } from "../lists/actions";
import { lists } from "../mac/mac";
import { macNow } from "../link";
import { sheet } from "../sheets/open";
import type { Command } from "./Menus";
import type { Named } from "./parts";
import { askModel } from "./Model";

export function useOwn(id: string, on: boolean, openPlus: () => void) {
  const navigation = useNavigation<{ canGoBack: () => boolean; goBack: () => void; navigate: (screen: "start", params: { project?: string; name: string }) => void }>();
  /** /new starts in this chat's project, as the desktop's New chat in the space's; the space showing stays. */
  const fresh = () => {
    const project = lists.get().rows.find((each) => each.id === id)?.project ?? undefined;
    navigation.navigate("start", { project, name: (project && lists.get().projects.find((each) => each.id === project)?.name) || "" });
  };
  const runs: Record<OwnCommand, () => void> = {
    model: () => askModel.set(askModel.get() + 1),
    effort: () => askModel.set(askModel.get() + 1),
    fast: () => askModel.set(askModel.get() + 1),
    permissions: openPlus,
    rename: () => {
      const row = lists.get().rows.find((each) => each.id === id);
      if (row) rename(row, macNow());
    },
    mcp: () => sheet.set({ id, kind: "servers" }),
    resume: () => navigation.canGoBack() && navigation.goBack(),
  };
  const rows: Command[] = on ? ownRows() : [];
  /** Runs one of these: whether `command` was one. */
  const pick = (command: Command) => {
    const own = command.id.startsWith("own:") && runs[command.id.slice("own:".length) as OwnCommand];
    if (own) own();
    return Boolean(own);
  };
  /** One typed and sent without picking it runs here, the words after it left in the field; whether it was one. */
  const typed = (parts: Draft["parts"], setField: (parts: Draft["parts"]) => void) => {
    const own = on ? ownTyped(parts) : null;
    if (!own) return false;
    setField(own.rest ? [own.rest] : []);
    if (own.name === "new") fresh();
    else runs[own.name]();
    return true;
  };
  /** A listed command typed whole at the message's start goes as its chip (`typedChip`), never dead text. The caller
   * puts the chips back as they were if the send didn't take the field. */
  const chip = (words: string, commands: Command[], named: { current: Named[] }) => {
    const found = typedChip(words, commands);
    if (found && !named.current.some((each) => each.label === found.label)) named.current = [...named.current, found];
  };
  return { rows, pick, typed, chip };
}
