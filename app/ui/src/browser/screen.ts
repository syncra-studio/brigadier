// The phone's checked browser verbs reach the same guest as the agent's hands.
import { tabsOf, tabsRead } from "../shell/tab-store";
import { agentPage, setPageAwake } from "./layer";
import { guardFocus, userComposing } from "./focus-guard";
import { browserPage, openPage, pageReady } from "./pages";
import { muteTabAudio, pollTabAudio, startTabAudio, stopTabAudio } from "./tabAudio";

const watches = new Map<string, unknown>();
export const isScreenWatched = (id: string): boolean => watches.has(id);

function clearWatch(tab: string, token: unknown): void {
  stopTabAudio(tab, token);
  if (watches.get(tab) === token) {
    watches.delete(tab);
    setPageAwake(tab, false, "phone");
  }
}

export async function screenCall(owner: string, op: Record<string, any>, take: (tab: string) => void): Promise<object> {
  if (op.op === "screen_watch") {
    watches.set(op.tab, op.token);
    setPageAwake(op.tab, true, "phone");
  }
  if (op.op === "screen_stop") {
    clearWatch(op.tab, op.token);
    try { return await window.brigadierShell.agent({ call: "screen", guest: agentPage(op.tab).guest, op }) as object; }
    catch { return { ok: true }; }
  }
  if (op.op === "screen_audio") return pollTabAudio(op.tab, op.token);
  const current = () => watches.get(op.tab) === op.token;
  if (!current()) throw new Error("This live view ended.");
  try {
    await tabsRead(owner, !["screen_ack", "screen_stop", "screen_mute"].includes(op.op));
    if (!current()) throw new Error("This live view ended.");
    const tab = tabsOf(owner).tabs.find((tab) => tab.id === op.tab && tab.kind === "browser");
    if (!tab) {
      clearWatch(op.tab, op.token);
      throw new Error("This tab closed.");
    }
    if (!pageReady(tab.id)) {
      if (op.op !== "screen_watch") throw new Error("This live view ended.");
      await openPage(owner, tab.id, browserPage(tab.id)?.url || tab.target || "about:blank", { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
    }
    if (!current()) throw new Error("This live view ended.");
    if (op.op === "screen_watch") setPageAwake(tab.id, true, "phone");
    if (op.op === "screen_mute") return muteTabAudio(op.tab, op.token, op.muted === true, agentPage(tab.id).guest);
    if (op.op === "screen_take" || op.op === "screen_give") {
      if (op.op === "screen_take") { take(tab.id); await window.brigadierShell.agent({ call: "release", guest: agentPage(tab.id).guest }); }
      if (!current()) throw new Error("This live view ended.");
      await window.brigadierShell.agent({ call: "screen", guest: agentPage(tab.id).guest, op: { token: op.token, op: "screen_hold", on: op.op === "screen_take" } });
      return { ok: true };
    }
    const { guest, element } = agentPage(tab.id);
    if (op.op === "screen_watch") startTabAudio(op.tab, op.token, guest, op.maxWidth === 780);
    if (op.op === "screen_input") {
      if (tab.driver) throw new Error("Take over this tab first.");
      if (userComposing()) throw new Error("The computer’s keyboard is composing text. Try again in a moment.");
      const restore = guardFocus(element);
      try { return await window.brigadierShell.agent({ call: "screenInput", guest, op }) as object; }
      finally { restore(); }
    }
    const res = await window.brigadierShell.agent({ call: "screen", guest, op }) as Record<string, unknown>;
    if (res?.ended) clearWatch(op.tab, op.token);
    return res;
  } catch (error) {
    if (op.op === "screen_watch" || op.op === "screen_ack") clearWatch(op.tab, op.token);
    throw error;
  }
}
