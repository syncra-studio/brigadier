// `-screen thread-board-<phase>`: the sample thread with a Mockups board at that phase (designing, designed, building,
// built), its line at the thread's end; `-sheet` after it opens the board's sheet. A set of SETS: designs as a live card,
// which takes comments and builds, or with `-offline` after it their pictures, the computer out of reach; `changed`: one
// of a set is another than before; `changing`, `onechanging`: one is being changed; `stage`: a set being drawn;
// `rounds`: two rounds, a third being drawn. Then the sheet's states: `loading`, `empty`, `error`, and `offline`
// (designing, out of reach).
import type { Board, BoardEl, BoardFrame } from "../../../app/shared/mockup";
import { designUrl } from "../../../app/shared/design";
import { File, Paths } from "expo-file-system";
import type { Item } from "../../../app/shared/thread";
import { canned, forMac } from "../compose/state";
import { sheet } from "../sheets/open";
import { keepImage } from "../thread/Image";
import { color } from "../theme";
import { thread } from "./mac";

// Small pictures of three directions and the built page, as each frame's last capture.
const SHOTS: Record<string, string> = {
  f1: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADJklEQVR42u3dsY2rUBCGUWJqIqICiqJSAiJiLEfXgUXoyAJmhoNOBf+dL9ndp9ct6wYk1ZkABAwIGBAwCBgQMCBg+OrnVszpAQ/jFIojFrCABYyABSxgBCxgASNgASNgAQsYAVcKGAQsYMAfcgACBgEDAgYEDAIG8gS8v95AUgIGAQMCBgQMAgYEDAgYEDAIGBAwIGAQMCBgQMCAgEHAgIABAQMCBgEDAgbyBRztvyyFfwgYBCxgELCAQcACRsACBgELGAQsYBCwgBGwgEHAAgYBCxgBCxgELGAQMOCfEwICBgQMAgYEDAgYBAwIOLrmK/0JWMA+AQtYwD4BC1jAPgELWMACFrCAfQIWsIB9AhawgH0C9occIGBAwICAQcCAgAEBAwIGAQMCBgQMAgYEzG/93B7FiwtYwAJGwAIWsIARsIAFLGABI2ABCxgBC1jAAkbAAhawgAWMgAUsYAEjYAELGAEjYAELGAELWMACRsACFrCABYyAQcBWAAEDAgYEDAIGBAwIGBAwCBgQMCBgEDAgYEDAgIBBwICAAQEDAgYBAwIG7g64Peyzj32u3EfADtQ+AvYADtQ+Anag9rGPgB2ofQQsYAdqHwF7APvYR8AO1D72iRTwME6hRDtQ+9hHwA7UPgIWsAO1j4A9gH3sI2AHah/7CNiB2kfAfg3g1yT28XtgB2of+wjYgdpHwAJ2oPYRsAewj30E7EDtYx8BO1D7CFjADtQ+Aj6+Zd1SO/tA7WMfATtQ+whYwA7UPgL2APaxT52A/RDCPvYRsAO1j4AF7EDtI2AP4EDtI2AHah/7CNiB2kfAfo1014Haxz4CdqD2EbCAHah9BOwB7GMfP8TyQxr72EfADtQ+AvYADtQ+Anag9rGPgB2ofQQsYAdqHwF7APvYR8AO1D72EbADtY+ABexA7SNgD2Af+wjYgdrHPgJ2oPYRsAdwoPYRsAO1j30E7EDtI2ABO1D7CNgD2Mc+Anag9rGPgB2ofQTsARyofQTsAexjHwE7UPsIWMAO1D4CBqIQMAgYEDAgYBAwIGBAwICAQcCAgAEBg4ABAQMCBgQM5X0AXbEMHCneK5cAAAAASUVORK5CYII=",
  f2: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADH0lEQVR42u3dIbKDQBBFUTQayQJGjkSzURY4Gg0iFYlKEXqaU3VW8KavSfLrD6UsQKcGE4CAAQEDAgYBAwIGBAwfxzYmc3vAre2hOGIBC1jACFjAAkbAAhYwAhYwAhawgBFwpoBBwAIG/JADEDAIGBAwIGAQMNBPwNM0A50SMAgYEDAgYBAwIGBAwICAQcCAgAEBg4ABAQMCBgQMAgYEDAgYEDAIGBAw0F/A0f5lKfxCwCBgAYOABQwCFjACFjAIWMAgYAGDgAWMgAUMAhYwCFjACFjAIGABg4ABf04ICBgQMAgYEDAgYBAwIODoal1JTMACRsACFjACFrCAEbCABSxgAQsYAQtYwAhYwAJGwH7IAQIGBAwIGAQMCBgQMCBgEDAgYEDAIGBAwFw7tvFVvLiABSxgBCxgAQsYAQtYwAIWMAIWsIARsIAFLGAELGABC1jACFjAAhYwAhawgBEwAhawgBGwgAUsYAQsYAELWMAIGARsBRAwIGBAwCBgQMCAgAEBg4ABAQMCBgEDAgYEDAgYBAwIGBAwIGAQMCBg4OmAa11fxT72+ec+Anag9hGwB3Cg9hGwA7WPfQTsQO0jYAE7UPsI2APYxz4CdqD2sU+kgFvbQ4l2oPaxj4AdqH0ELGAHah8BewD72EfADtQ+9hGwA7WPgH0N4GsS+/ge2IHaxz4CdqD2EbCAHah9BOwB7GMfATtQ+9hHwA7UPgIWsAO1j4C/Slm6dveB2sc+Anag9hGwgB2ofQTsAexjnzwB+xDCPvYRsAO1j4AF7EDtI2AP4EDtI2AHah/7CNiB2kfAvkZ66kDtYx8BO1D7CFjADtQ+AvYA9rGPD7F8SGMf+wjYgdpHwB7AgdpHwA7UPvYRsAO1j4AF7EDtI2APYB/7CNiB2sc+Anag9hGwgB2ofQTsAexjHwE7UPvYR8AO1D4C9gAO1D4CdqD2sY+AHah9BCxgB2ofAXsA+9hHwA7UPvYRsAO1j4A9gAO1j4A9gH3sI2AHah8BC9iB2kfAQBQCBgEDAgYEDAIGBAwIGBAwCBgQMCBgEDAgYEDAgIAhvRNl8xWN4R9zrAAAAABJRU5ErkJggg==",
  f3: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADI0lEQVR42u3dIa6DUBCGURaCQKLR7D9IloBEVV7RkFDRVFYRYO5wkrOC/85n2r68Zl1moFKNCUDAgIABAYOAAQEDAoavaRySOT3gvmtDccQCFrCAEbCABYyABSxgBCxgBCxgASPgTAGDgAUM+CEHIGAQMCBgQMAgYKCegN/lBVRKwCBgQMCAgEHAgIABAQMCBgEDAgYEDAIGBAwIGBAwCBgQMCBgQMAgYEDAQH0BR/uXpXCEgEHAAgYBCxgELGAELGAQsIBBwAIGAQsYAQsYBCxgELCAEbCAQcACBgED/pwQEDAgYBAwIGBAwCBgQMDR7VshMQELGAELWMAIWMACRsACFrCABSxgBCxgASNgAQsYAfshBwgYEDAgYBAwIGBAwICAQcCAgAEBg4ABAfPfNA6P4sUFLGABI2ABC1jACFjAAhawgBGwgAWMgAUsYAEjYAELWMACRsACFrCAEbCABYyAEbCABYyABSxgASNgAQtYwAJGwCBgK4CAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgYEDAIGBAwICAAQGDgAEBA3cHvG/lUexjnyv3EbADtY+APYADtY+AHah97CNgB2ofAQvYgdpHwB7APvYRsAO1j30iBdx3bSjRDtQ+9hGwA7WPgAXsQO0jYA9gH/sI2IHaxz4CdqD2EbCvAXxNYh/fAztQ+9hHwA7UPgIWsAO1j4A9gH3sI2AHah/7CNiB2kfAAnag9hHwz7rMVTv7QO1jHwE7UPsIWMAO1D4C9gD2sU+egH0IYR/7CNiB2kfAAnag9hGwB3Cg9hGwA7WPfQTsQO0jYF8j3XWg9rGPgB2ofQQsYAdqHwF7APvYx4dYPqSxj30E7EDtI2AP4EDtI2AHah/7CNiB2kfAAnag9hGwB7CPfQTsQO1jHwE7UPsIWMAO1D4C9gD2sY+AHah97CNgB2ofAXsAB2ofATtQ+9hHwA7UPgIWsAO1j4A9gH3sI2AHah/7CNiB2kfAHsCB2kfAHsA+9hGwA7WPgAXsQO0jYCAKAYOAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgYEDAkN4HOYkeoDWFDFIAAAAASUVORK5CYII=",
  f4: "iVBORw0KGgoAAAANSUhEUgAAAUAAAADICAIAAAAWZq/8AAADJ0lEQVR42u3dsY2rYBCFUUqiACIqIKY6aiMgIrblCAfIoSMEzAwHnQruP1+yu0+vmZcVSKoxAQgYEDAgYBAwIGBAwLBrp7GY0wPu+iEURyxgAQsYAQtYwAhYwAJGwAJGwAIWMAKuFDAIWMCAP+QABAwCBgQMCBgEDOQJ+PX+AEkJGAQMCBgQMAgYEDAgYEDAIGBAwICAQcCAgAEBAwIGAQMCBgQMCBgEDAgYyBdwtP+yFI4QMAhYwCBgAYOABYyABQwCFjAIWMAgYAEjYAGDgAUMAhYwAhYwCFjAIGDAPycEBAwIGAQMCBgQMAgYEHB0m6/0J2AB+wQsYAH7BCxgAfsELGABC1jAAvYJWMAC9glYwAL2CdgfcoCAAQEDAgYBAwIGBAwIGAQMCBgQMAgYEDD/tdP4KF5cwAIWMAIWsIAFjIAFLGABCxgBC1jACFjAAhYwAhawgAUsYAQsYAELGAELWMAIGAELWMAIWMACFjACFrCABSxgBAwCtgIIGBAwIGAQMCBgQMCAgEHAgIABAYOAAQEDAgYEDAIGBAwIGBAwCBgQMHB3wNvDPvvY58p9BOxA7SNgD+BA7SNgB2of+wjYgdpHwAJ2oPYRsAewj30E7EDtY59IAXf9EEq0A7WPfQTsQO0jYAE7UPsI2APYxz4CdqD2sY+AHah9BOzXAH5NYh+/B3ag9rGPgB2ofQQsYAdqHwF7APvYR8AO1D72EbADtY+ABexA7SPg3zcva2pnH6h97CNgB2ofAQvYgdpHwB7APvapE7AfQtjHPgJ2oPYRsIAdqH0E7AEcqH0E7EDtYx8BO1D7CNivke46UPvYR8AO1D4CFrADtY+APYB97OOHWH5IYx/7CNiB2kfAHsCB2kfADtQ+9hGwA7WPgAXsQO0jYA9gH/sI2IHaxz4CdqD2EbCAHah9BOwB7GMfATtQ+9hHwA7UPgL2AA7UPgJ2oPaxj4AdqH0ELGAHah8BewD72EfADtQ+9hGwA7WPgD2AA7WPgD2AfewjYAdqHwEL2IHaR8BAFAIGAQMCBgQMAgYEDAgYEDAIGBAwIGAQMCBgQMCAgKG8L1D5RF8joxL+AAAAAElFTkSuQmCC",
};

// The agents' tab group colours, by name.
const HUE = "blue green orange purple".split(" ");
const PHASES = ["designing", "designed", "building", "built"] as const;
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
  const pins: Board["pins"] = [{ n: 1, frame: "f1", x: 160, y: 94, el: el("f1", "Start button"), text: "Make this bigger", kind: "comment", state: at === 0 ? "open" : "done" }];
  return { session: "s1", title: "New pricing page", phase, level: 1, frames, agents, pins, picked: at >= 2 ? "f1" : null, startedAt: now - 4 * 60_000 - 12_000 };
}

const PLANS = [["Free", 0, "One project"], ["Team", 12, "Every project, five people"], ["Company", 30, "Everyone, with single sign-on"]] as const;
const plan = ([name, price, line]: (typeof PLANS)[number]) => `<label class=plan><input type=radio name=plan value="${name}" ${price === 12 ? "checked" : ""}><b>${name}</b><span>$${price}</span><small>${line}</small></label>`;
const THREE = ["Calm", "Dense", "Split"], PLAIN = "Plain page with no colours of its own", TABLE = "Wide table made for a big screen";
/** The sets of designs, by the screen's name: `broken` has one that throws as it starts. */
const SETS: Record<string, string[]> = { set: THREE, broken: THREE, phone: THREE, one: ["Calm"], changed: THREE, changing: [PLAIN, "Calm", "Split"], onechanging: ["Calm"], five: [...THREE, PLAIN, TABLE], rounds: THREE };
/** Designs of one page, as an agent draws them: fields that keep, a link out and a button that counts. */
const PAGE = `<!doctype html><title>Pricing</title><style>
  *{box-sizing:border-box} body{margin:0;font:16px/1.4 system-ui;background:${color.background}}
  section{padding:28px 20px} section:not([data-design^=Plain]){background:${color.background};color:${color.foreground}} h1{margin:0 0 6px;font-size:28px} p,small{color:${color.mutedForeground}} small{display:block}
  .plan{display:block;margin:10px 0;padding:14px;border:1px solid ${color.border};border-radius:16px} .plan span{float:right}
  input[type=email]{width:100%;height:44px;margin:12px 0;padding:0 14px;font-size:16px;border:1px solid ${color.border};border-radius:12px;background:${color.card};color:inherit}
  button{width:100%;height:48px;border:0;border-radius:24px;font-size:16px;background:${color.foreground};color:${color.background}} a{color:${color.link}}
  [data-design=Dense] .plan{margin:0;border-radius:0;padding:9px 12px} [data-design=Split] .plans{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  [data-design=Split] .plan span{float:none;display:block;font-size:22px} [data-design^=Wide]{width:1024px}
</style>${[...THREE, PLAIN, TABLE].map((name) => `<section data-design="${name}"><h1>${name === "Dense" ? "Plans" : "Pick a plan"}</h1><p>Change or stop any time.</p>
  <div class=plans>${PLANS.map(plan).join("").replaceAll("name=plan", `name=${name}-plan`)}</div><input type=email name="${name}-email" placeholder="you@work.com" aria-label="Email">
  <button onclick="this.textContent='Started '+(this.n=(this.n||0)+1)">Start with this plan</button><p>Not sure? <a href="https://example.com/compare">Compare the plans</a></p></section>`).join("")}`;
const BROKEN = `<!doctype html><script>throw new Error("chart is not defined")</script>`;

/** Its designs' pages as brought over from the computer, and a computer that takes the comments and builds. */
function loadDesigns(board: Board) {
  for (const [n, html] of [PAGE, BROKEN].entries()) {
    const file = new File(Paths.cache, `sample-designs-${n + 1}.html`);
    file.create({ overwrite: true });
    file.write(html);
    keepImage("s1", `board/pages/${n + 1}.html`, file.uri);
  }
  const push = (change: Partial<Board>) => (Object.assign(board, change), thread.set({ ...thread.get()!, session: { ...thread.get()!.session!, board: { ...board } } }));
  canned.reply = ([kind, , verb, json]) => {
    if (kind === "chips") return { ok: true, chips: forMac().chips.of("s1") };
    if (kind !== "mockup") return undefined;
    const ask = JSON.parse(json!);
    if (verb === "build") {
      const built = { ...board.frames.find((f) => f.id === ask.frame)!, id: "built", kind: "built" as const, state: "drawing" as const, url: "", shot: null };
      push({ picked: ask.frame, phase: "building", frames: [...board.frames.filter((f) => f.kind !== "built"), built] });
      setTimeout(() => push({ phase: "built", frames: board.frames.map((f) => (f.id === "built" ? { ...f, state: "ready", shot: "/attachment/s1/board-f4" } : f)) }), 6000);
    }
    return { ok: true, board: { ...board } };
  };
}

export function loadBoard(screen: string) {
  for (const [id, data] of Object.entries(SHOTS)) keepImage("s1", `board-${id}`, `data:image/png;base64,${data}`);
  const name = screen.replace(/^thread-board-/, "").replace(/-(sheet|offline)$/, "");
  const open = thread.get()!;
  const base = { ...open.session!, approvals: [], questions: [] };
  const card = { id: "bd1", turnId: "", kind: "board", card: "live" } as Item;
  if (name === "loading") thread.set({ id: "s1", status: "loading", session: { ...base, board: null } });
  // After the thread screen opens it, which asks the computer again and waits there.
  else if (name === "error") setTimeout(() => thread.set({ id: "s1", status: "error", session: { ...base, board: null }, error: "unreachable" }), 1500);
  else if (name === "empty") thread.set({ id: "s1", status: "ready", session: { ...base, board: null } });
  else {
    const names = SETS[name];
    const board = boardAt(name === "offline" ? "designing" : names || name === "stage" ? "designed" : (name as Board["phase"]));
    const about = { ...card, feature: 0, title: board.title, screen: name === "phone" ? "phone" : "desktop" };
    if (names) {
      board.screen = about.screen as Board["screen"];
      // One worker draws a set.
      board.agents = board.agents.slice(0, 1);
      board.frames = names.map((each, at) => ({ ...board.frames[at % 3]!, id: `f${at + 1}`, name: each, url: designUrl(`mockup://s1/p${name === "broken" && at === 0 ? 2 : 1}/page`, each), ...(name === "phone" && { w: 393, h: 640 }) }));
      if (name === "rounds") {
        board.frames = [1, 2].flatMap((round) => board.frames.map((f) => ({ ...f, id: round === 1 ? f.id : `${f.id}b`, round })));
        board.stage = { at: Date.now() - 72_000, round: 3, names: [], drafts: [] };
        board.agents[0]!.state = "working";
      }
      if (!screen.endsWith("-offline")) loadDesigns(board);
    }
    const change = name.endsWith("changing") && names!.slice(0, 1);
    if (change || name === "stage") board.stage = { at: Date.now() - 72_000, names: change || THREE, drafts: [] };
    const row = change ? { ...about, card: "stage", names: change } : names
      ? { ...about, card: "set", version: 0, designs: board.frames.slice(-names.length).map((f, at) => ({ ...(name === "changed" && at === 1 && { changed: true }), name: f.name, frame: f.id, url: f.url, shot: f.shot!, w: f.w, h: f.h })) }
      : name === "stage" ? { ...about, card: "stage", names: THREE, worker: "d2" } : card;
    thread.set({ id: "s1", status: "ready", session: { ...base, items: [...base.items, row as Item], board } });
  }
  if (screen.endsWith("-sheet") || ["loading", "error", "empty", "offline"].includes(name)) sheet.set({ id: "s1", kind: "board" });
}
