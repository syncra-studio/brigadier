// `-screen thread-board-<phase>`: the sample thread with a Mockups board at that phase (designing, designed, building,
// reviewing, reviewed, shipped), its cards at the thread's end; `-sheet` after it opens the board's sheet. Then the
// sheet's states: `thread-board-loading`, `-empty`, `-error`, and `-offline` (designing, its computer out of reach).
import type { Board, BoardEl, BoardFrame } from "../../../app/shared/mockup";
import type { Item } from "../../../app/shared/thread";
import { sheet } from "../sheets/open";
import { keepImage } from "../thread/Image";
import { thread } from "./mac";

// Small pictures of three directions and the built page, as each frame's last capture.
const SHOTS: Record<string, string> = {
  f1: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADJklEQVR42u3dsY2rUBCGUWJqIqICiqJSAiJiLEfXgUXoyAJmhoNOBf+dL9ndp9ct6wYk1ZkABAwIGBAwCBgQMCBg+OrnVszpAQ/jFIojFrCABYyABSxgBCxgASNgASNgAQsYAVcKGAQsYMAfcgACBgEDAgYEDAIG8gS8v95AUgIGAQMCBgQMAgYEDAgYEDAIGBAwIGAQMCBgQMCAgEHAgIABAQMCBgEDAgbyBRztvyyFfwgYBCxgELCAQcACRsACBgELGAQsYBCwgBGwgEHAAgYBCxgBCxgELGAQMOCfEwICBgQMAgYEDAgYBAwIOLrmK/0JWMA+AQtYwD4BC1jAPgELWMACFrCAfQIWsIB9AhawgH0C9occIGBAwICAQcCAgAEBAwIGAQMCBgQMAgYEzG/93B7FiwtYwAJGwAIWsIARsIAFLGABI2ABCxgBC1jAAkbAAhawgAWMgAUsYAEjYAELGAEjYAELGAELWMACRsACFrCABYyAQcBWAAEDAgYEDAIGBAwIGBAwCBgQMCBgEDAgYEDAgIBBwICAAQEDAgYBAwIG7g64Peyzj32u3EfADtQ+AvYADtQ+Anag9rGPgB2ofQQsYAdqHwF7APvYR8AO1D72iRTwME6hRDtQ+9hHwA7UPgIWsAO1j4A9gH3sI2AHah/7CNiB2kfAfg3g1yT28XtgB2of+wjYgdpHwAJ2oPYRsAewj30E7EDtYx8BO1D7CFjADtQ+Aj6+Zd1SO/tA7WMfATtQ+whYwA7UPgL2APaxT52A/RDCPvYRsAO1j4AF7EDtI2AP4EDtI2AHah/7CNiB2kfAfo1014Haxz4CdqD2EbCAHah9BOwB7GMfP8TyQxr72EfADtQ+AvYADtQ+Anag9rGPgB2ofQQsYAdqHwF7APvYR8AO1D72EbADtY+ABexA7SNgD2Af+wjYgdrHPgJ2oPYRsAdwoPYRsAO1j30E7EDtI2ABO1D7CNgD2Mc+Anag9rGPgB2ofQTsARyofQTsAexjHwE7UPsIWMAO1D4CBqIQMAgYEDAgYBAwIGBAwICAQcCAgAEBg4ABAQMCBgQM5X0AXbEMHCneK5cAAAAASUVORK5CYII=",
  f2: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADH0lEQVR42u3dIbKDQBBFUTQayQJGjkSzURY4Gg0iFYlKEXqaU3VW8KavSfLrD6UsQKcGE4CAAQEDAgYBAwIGBAwfxzYmc3vAre2hOGIBC1jACFjAAkbAAhYwAhYwAhawgBFwpoBBwAIG/JADEDAIGBAwIGAQMNBPwNM0A50SMAgYEDAgYBAwIGBAwICAQcCAgAEBg4ABAQMCBgQMAgYEDAgYEDAIGBAw0F/A0f5lKfxCwCBgAYOABQwCFjACFjAIWMAgYAGDgAWMgAUMAhYwCFjACFjAIGABg4ABf04ICBgQMAgYEDAgYBAwIODoal1JTMACRsACFjACFrCAEbCABSxgAQsYAQtYwAhYwAJGwH7IAQIGBAwIGAQMCBgQMCBgEDAgYEDAIGBAwFw7tvFVvLiABSxgBCxgAQsYAQtYwAIWMAIWsIARsIAFLGAELGABC1jACFjAAhYwAhawgBEwAhawgBGwgAUsYAQsYAELWMAIGARsBRAwIGBAwCBgQMCAgAEBg4ABAQMCBgEDAgYEDAgYBAwIGBAwIGAQMCBg4OmAa11fxT72+ec+Anag9hGwB3Cg9hGwA7WPfQTsQO0jYAE7UPsI2APYxz4CdqD2sU+kgFvbQ4l2oPaxj4AdqH0ELGAHah8BewD72EfADtQ+9hGwA7WPgH0N4GsS+/ge2IHaxz4CdqD2EbCAHah9BOwB7GMfATtQ+9hHwA7UPgIWsAO1j4C/Slm6dveB2sc+Anag9hGwgB2ofQTsAexjnzwB+xDCPvYRsAO1j4AF7EDtI2AP4EDtI2AHah/7CNiB2kfAvkZ66kDtYx8BO1D7CFjADtQ+AvYA9rGPD7F8SGMf+wjYgdpHwB7AgdpHwA7UPvYRsAO1j4AF7EDtI2APYB/7CNiB2sc+Anag9hGwgB2ofQTsAexjHwE7UPvYR8AO1D4C9gAO1D4CdqD2sY+AHah9BCxgB2ofAXsA+9hHwA7UPvYRsAO1j4A9gAO1j4A9gH3sI2AHah8BC9iB2kfAQBQCBgEDAgYEDAIGBAwIGBAwCBgQMCBgEDAgYEDAgIAhvRNl8xWN4R9zrAAAAABJRU5ErkJggg==",
  f3: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADI0lEQVR42u3dIa6DUBCGURaCQKLR7D9IloBEVV7RkFDRVFYRYO5wkrOC/85n2r68Zl1moFKNCUDAgIABAYOAAQEDAoavaRySOT3gvmtDccQCFrCAEbCABYyABSxgBCxgBCxgASPgTAGDgAUM+CEHIGAQMCBgQMAgYKCegN/lBVRKwCBgQMCAgEHAgIABAQMCBgEDAgYEDAIGBAwIGBAwCBgQMCBgQMAgYEDAQH0BR/uXpXCEgEHAAgYBCxgELGAELGAQsIBBwAIGAQsYAQsYBCxgELCAEbCAQcACBgED/pwQEDAgYBAwIGBAwCBgQMDR7VshMQELGAELWMAIWMACRsACFrCABSxgBCxgASNgAQsYAfshBwgYEDAgYBAwIGBAwICAQcCAgAEBg4ABAfPfNA6P4sUFLGABI2ABC1jACFjAAhawgBGwgAWMgAUsYAEjYAELWMACRsACFrCAEbCABYyAEbCABYyABSxgASNgAQtYwAJGwCBgK4CAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgYEDAIGBAwICAAQGDgAEBA3cHvG/lUexjnyv3EbADtY+APYADtY+AHah97CNgB2ofAQvYgdpHwB7APvYRsAO1j30iBdx3bSjRDtQ+9hGwA7WPgAXsQO0jYA9gH/sI2IHaxz4CdqD2EbCvAXxNYh/fAztQ+9hHwA7UPgIWsAO1j4A9gH3sI2AHah/7CNiB2kfAAnag9hHwz7rMVTv7QO1jHwE7UPsIWMAO1D4C9gD2sU+egH0IYR/7CNiB2kfAAnag9hGwB3Cg9hGwA7WPfQTsQO0jYF8j3XWg9rGPgB2ofQQsYAdqHwF7APvYx4dYPqSxj30E7EDtI2AP4EDtI2AHah/7CNiB2kfAAnag9hGwB7CPfQTsQO1jHwE7UPsIWMAO1D4C9gD2sY+AHah97CNgB2ofAXsAB2ofATtQ+9hHwA7UPgIWsAO1j4A9gH3sI2AHah/7CNiB2kfAHsCB2kfAHsA+9hGwA7WPgAXsQO0jYCAKAYOAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgYEDAkN4HOYkeoDWFDFIAAAAASUVORK5CYII=",
  f4: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADJ0lEQVR42u3dsY2rYBCFUUqiACIqIKY6aiMgIrblCAfIoSMEzAwHnQruP1+yu0+vmZcVSKoxAQgYEDAgYBAwIGBAwLBrp7GY0wPu+iEURyxgAQsYAQtYwAhYwAJGwAJGwAIWMAKuFDAIWMCAP+QABAwCBgQMCBgEDOQJ+PX+AEkJGAQMCBgQMAgYEDAgYEDAIGBAwICAQcCAgAEBAwIGAQMCBgQMCBgEDAgYyBdwtP+yFI4QMAhYwCBgAYOABYyABQwCFjAIWMAgYAEjYAGDgAUMAhYwAhYwCFjAIGDAPycEBAwIGAQMCBgQMAgYEHB0m6/0J2AB+wQsYAH7BCxgAfsELGABC1jAAvYJWMAC9glYwAL2CdgfcoCAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDD/tdP4KF5cwAIWMAIWsIAFjIAFLGABCxgBC1jACFjAAhYwAhawgAUsYAQsYAELGAELWMAIGAELWMAIWMACFjACFrCABSxgBAwCtgIIGBAwIGAQMCBgQMCAgEHAgIABAYOAAQEDAgYEDAIGBAwIGBAwCBgQMHB3wNvDPvvY58p9BOxA7SNgD+BA7SNgB2of+wjYgdpHwAJ2oPYRsAewj30E7EDtY59IAXf9EEq0A7WPfQTsQO0jYAE7UPsI2APYxz4CdqD2sY+AHah9BOzXAH5NYh+/B3ag9rGPgB2ofQQsYAdqHwF7APvYR8AO1D72EbADtY+ABexA7SPg3zcva2pnH6h97CNgB2ofAQvYgdpHwB7APvapE7AfQtjHPgJ2oPYRsIAdqH0E7AEcqH0E7EDtYx8BO1D7CNivke46UPvYR8AO1D4CFrADtY+APYB97OOHWH5IYx/7CNiB2kfAHsCB2kfADtQ+9hGwA7WPgAXsQO0jYA9gH/sI2IHaxz4CdqD2EbCAHah9BOwB7GMfATtQ+9hHwA7UPgL2AA7UPgJ2oPaxj4AdqH0ELGAHah8BewD72EfADtQ+9hGwA7WPgD2AA7WPgD2AfewjYAdqHwEL2IHaR8BAFAIGAQMCBgQMAgYEDAgYEDAIGBAwIGAQMCBgQMCAgKG8L1D5RF8joxL+AAAAAElFTkSuQmCC",
};

// The agents' tab group colours, by name.
const HUE = "blue green orange purple pink".split(" ");
const PHASES = ["designing", "designed", "building", "reviewing", "reviewed", "shipped"] as const;
const el = (frame: string, name: string): BoardEl => ({ frame, name, selector: "" });

function boardAt(phase: Board["phase"]): Board {
  const at = PHASES.indexOf(phase as (typeof PHASES)[number]);
  const now = Date.now();
  const frame = (id: string, name: string, level: 0 | 1 | 2, state: BoardFrame["state"], more: Partial<BoardFrame> = {}): BoardFrame =>
    ({ id, name, kind: "direction", url: "", shot: state === "ready" ? `/attachment/s1/board-${id}` : null, x: 0, y: 0, w: 1280, h: 800, state, level, drawn: 7, of: 7, at: now, ...more });
  const designing = at === 0;
  const frames = [
    frame("f1", "Calm", 0, "ready"),
    frame("f2", "Bold", 1, designing ? "drawing" : "ready", designing ? { step: "Pricing table", drawn: 3, of: 6 } : {}),
    frame("f3", "Editorial", 2, designing ? "failed" : "ready"),
  ];
  if (at >= 2) frames.push({ ...frame("f4", "Calm, built", 0, at === 2 ? "drawing" : "ready", at === 2 ? { step: "Plan toggle", drawn: 4, of: 7 } : {}), kind: "built", shot: at === 2 ? null : "/attachment/s1/board-f4" });
  const agents: Board["agents"] = [
    { id: "d1", role: "designer", frame: "f1", name: "Ada", model: "Opus 5.5", color: HUE[0]!, state: "idle", line: "7 sections drawn" },
    { id: "d2", role: "designer", frame: "f2", name: "Grace", model: "GPT-6", color: HUE[1]!, state: designing ? "working" : "idle", line: designing ? "Drawing the pricing table" : "6 sections drawn" },
    { id: "d3", role: "designer", frame: "f3", name: "Linus", model: "Qwen 4, local", color: HUE[2]!, state: designing ? "failed" : "idle", line: designing ? "Its page didn't load" : "5 sections drawn" },
  ];
  if (at >= 2) agents.push({ id: "b1", role: "builder", frame: "f4", name: "Builder", model: "Opus 5.5", color: HUE[3]!, state: at === 2 ? "working" : "idle", line: at === 2 ? "Wiring the plan toggle" : "Built in 4 files" });
  if (at >= 3) agents.push({ id: "r1", role: "reviewer", frame: "f4", name: "Reviewer", model: "Sonnet 5.5", color: HUE[4]!, state: at === 3 ? "working" : "idle", line: at === 3 ? "Comparing the footer" : "3 differences found" });
  const pins: Board["pins"] = [{ n: 1, frame: "f1", x: 160, y: 94, el: el("f1", "Start button"), text: "Make this bigger", kind: "comment", state: at === 0 ? "working" : "done" }];
  if (at >= 3) {
    pins.push(
      { n: 2, frame: "f4", x: 40, y: 10, el: el("f4", "Header"), text: "The header is 8px taller than the mockup", kind: "finding", state: at === 3 ? "working" : "done" },
      { n: 3, frame: "f4", x: 120, y: 150, el: el("f4", "Plan card"), text: "Card corners are square, the mockup's are round", kind: "finding", state: at === 3 ? "open" : at === 4 ? "open" : "done" },
    );
    if (at >= 4) pins.push({ n: 4, frame: "f4", x: 200, y: 170, el: null, text: "Footer links use the old grey", kind: "finding", state: "kept" });
  }
  const chat: Board["chat"] = [
    { id: 1, who: "you", parts: ["Make the ", el("f1", "Start button"), " bigger"], at: now - 90_000 },
    { id: 2, who: "d1", parts: at === 0 ? ["On it: the ", el("f1", "Start button"), " next"] : ["Done: the ", el("f1", "Start button"), " is 48px tall now"], at: now - 60_000 },
  ];
  // Pending: what the user sent waits its turn while the designers draw.
  if (designing) chat.push({ id: 3, who: "you", parts: ["Try a darker ", el("f2", "Header")], at: now - 5_000, queued: true });
  return { session: "s1", title: "New pricing page", phase, level: 1, frames, agents, pins, chat, picked: at >= 2 ? "f1" : null, startedAt: now - 4 * 60_000 - 12_000, endedAt: at === 5 ? now - 30_000 : null };
}

export function loadBoard(screen: string) {
  for (const [id, data] of Object.entries(SHOTS)) keepImage("s1", `board-${id}`, `data:image/png;base64,${data}`);
  const name = screen.replace(/^thread-board-/, "").replace(/-sheet$/, "");
  const open = thread.get()!;
  const base = { ...open.session!, approvals: [], questions: [] };
  const card = (n: string, which: "live" | "review") => ({ id: n, turnId: "", kind: "board", card: which }) as Item;
  if (name === "loading") thread.set({ id: "s1", status: "loading", session: { ...base, board: null } });
  // After the thread screen opens it, which asks the computer again and waits there.
  else if (name === "error") setTimeout(() => thread.set({ id: "s1", status: "error", session: { ...base, board: null }, error: "unreachable" }), 1500);
  else if (name === "empty") thread.set({ id: "s1", status: "ready", session: { ...base, board: null } });
  else {
    const board = boardAt(name === "offline" ? "designing" : (name as Board["phase"]));
    const review = PHASES.indexOf(board.phase as (typeof PHASES)[number]) >= 3;
    thread.set({ id: "s1", status: "ready", session: { ...base, items: [...base.items, card("bd1", "live"), ...(review ? [card("bd2", "review")] : [])], board } });
  }
  if (screen.endsWith("-sheet") || ["loading", "error", "empty", "offline"].includes(name)) sheet.set({ id: "s1", kind: "board" });
}
