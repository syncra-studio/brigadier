// The Cards page: a setup or suggestion card for every feature Rust can put up, worked through as Rust does it.
import { useRef } from "react";

import type { Offer, OfferField, OfferStep } from "../../../shared/offer";
import { onAnswered, useRun } from "./demo-daemon";
import { changed, type Entry, type Group, Rows, type Shown, useChat, useStart } from "./demo-parts";
import type { Item } from "./item";

const STEP_MS = 1_400;
/** How long the user is away at the other page, before the card sees it done. */
const AWAY_MS = 6_000;
/** The command that ends what each of the app's own dialogs is open for. */
const ENDS: Record<string, string> = { "browser-import": "browser - imports place", phone: "remote allow" };

type Wait = Pick<OfferStep, "detail" | "code" | "open">;
type Step = { label: string; wait?: Wait; loads?: boolean };
type Kind = {
  /** When an agent puts it up. */
  when: string;
  steps?: Step[];
  /** Why it fails; `wrong`: it goes back to its form instead. */
  fails?: string;
  wrong?: string;
} & Pick<Offer, "feature" | "title" | "explain" | "why" | "accept"> &
  Partial<Pick<Offer, "need" | "mark" | "fields" | "undo" | "keeps" | "result" | "next">>;

const step = (label: string, wait?: Wait): Step => ({ label, wait });
const loads = (label: string): Step => ({ label, loads: true });
const field = (key: string, label: string, type: OfferField["type"], value = "", more: Partial<OfferField> = {}): OfferField => ({ key, label, type, value, ...more });
const pane = (name: string, target: string): Wait => ({ detail: `Turn on Brigadier Computer Use under ${name}.`, open: { kind: "system", target, label: "Open System Settings" } });
const code = (name: string): Wait => ({ detail: `Type this code on ${name}’s page.`, code: "WDJB-MJHT", open: { kind: "url", target: "about:blank", label: `Open ${name}` } });
const repeats = [["daily", "Every day"], ["weekdays", "Weekdays"], ["weekly", "Some days"], ["monthly", "Every month"], ["hourly", "Every hour"], ["once", "Once"]] as const;
const on = (...values: string[]) => ({ only: { key: "repeat", values } });

const SETUP: Kind[] = [
  {
    feature: "computer", title: "Turn on computer use", explain: "Agents can see and use the apps on this computer, in the background.", why: "The export only works from the app’s own menu.", accept: "Turn on", undo: "Turn off", keeps: "The helper app and the permissions you gave it stay.",
    when: "When the task needs an app on this computer clicked or checked.",
    steps: [step("Turn on computer use"), loads("Get the helper app"), step("Allow Accessibility", pane("Accessibility", "accessibility")), step("Allow Screen Recording", pane("Screen Recording", "screenRecording"))],
  },
  {
    feature: "sim", title: "Set up iPhone simulators", explain: "Agents can run your app on a phone or tablet drawn on this computer.", why: "I need to check the sign-in page on a phone.", accept: "Set up", undo: "Turn off", keeps: "What was downloaded stays, ready for next time.",
    when: "When a phone app must be run or checked and no iPhone simulator is there.",
    steps: [step("Turn on Simulators"), loads("Get the simulator helper"), step("Install Xcode", { detail: "Get it from the App Store, then open it once. This goes on by itself.", open: { kind: "url", target: "about:blank", label: "Open the App Store" } }), loads("Get the iPhone simulator")],
    fails: "Not enough disk space: 8 GB needed, 3 GB free.",
  },
  {
    feature: "sim", title: "Set up Android emulators", explain: "Agents can run your app on a phone or tablet drawn on this computer.", why: "The bug only shows on Android.", accept: "Set up", undo: "Turn off", keeps: "What was downloaded stays, ready for next time.",
    when: "When a phone app must be run or checked and no Android emulator is there.",
    steps: [step("Turn on Simulators"), loads("Get Java for Android"), loads("Get the Android emulator")], fails: "Not enough disk space: 1.5 GB needed, 0.4 GB free.",
  },
  {
    feature: "browser", title: "Let agents use Brigadier's browser", explain: "Agents open, read and check web pages in a tab beside the chat.", why: "I want to check the page I just changed.", accept: "Turn on", undo: "Undo", next: { feature: "browser-import", label: "Import your sign-ins" },
    when: "When a page must be read or clicked and agents may only open your own browser.", steps: [step("Use Brigadier's browser")],
  },
  {
    feature: "browser-links", title: "Open web links in Brigadier's browser", explain: "Links in answers, search results and pull requests open in a tab beside the chat.", why: "You asked for the links beside the chat.", accept: "Turn on", undo: "Undo",
    when: "When you want web links beside the chat and they open elsewhere.", steps: [step("Open web links here")],
  },
  {
    feature: "browser-local", title: "Open local pages in Brigadier's browser", explain: "Sites running on this computer, such as a preview, open in a tab beside the chat.", why: "The preview is easier to follow beside the chat.", accept: "Turn on", undo: "Undo",
    when: "When you want a running site beside the chat and local pages open elsewhere.", steps: [step("Open local pages here")],
  },
  {
    feature: "browser-import", title: "Bring your sign-ins into Brigadier's browser", explain: "Pick a browser, and the sites you're signed in to there work here too.", why: "The page needs the account you use in your own browser.", accept: "Choose", result: "Ready",
    when: "When a page in the agent’s tab needs your own sign-in.", steps: [step("Pick what to bring", { detail: "Pick a browser and what to bring.", open: { kind: "dialog", target: "browser-import", label: "Choose" } })],
  },
  {
    feature: "github", title: "Connect GitHub", explain: "Brigadier signs in through GitHub's own page, and never sees your password.", why: "I need it to read the failing check.", accept: "Connect", result: "Connected",
    when: "When the task needs pull requests, issues or private repos on GitHub.", steps: [step("Sign in to GitHub", code("GitHub"))], fails: "The code ran out before it was used.",
  },
  {
    feature: "gitlab", title: "Connect GitLab", explain: "Brigadier signs in through GitLab's own page, and never sees your password.", why: "I need it to open the merge request.", accept: "Connect", result: "Connected",
    when: "When the task needs merge requests, issues or private repos on GitLab.", steps: [step("Sign in to GitLab", code("GitLab"))], fails: "The code ran out before it was used.",
  },
  {
    feature: "bitbucket", title: "Connect Bitbucket", explain: "The token stays in this computer's safe storage. Agents never see it.", why: "I need it to open the pull request you asked for.", accept: "Connect", result: "Connected", undo: "Disconnect", keeps: "The token itself stays in your Atlassian account.",
    when: "When the task needs pull requests or private repos on Bitbucket.", steps: [step("Check the token")], wrong: "Bitbucket didn't accept this token. Check that it hasn't expired.",
    fields: [field("email", "Atlassian email", "text"), field("token", "API token", "secret", "", { hint: "Make one at id.atlassian.com, under Security, API tokens, with scopes for Bitbucket." })],
  },
  {
    feature: "mcp", title: "Sign in to Linear", explain: "You sign in on its own page. Agents then use its tools, never your password.", why: "The task you named lives there.", accept: "Sign in", undo: "Sign out", mark: { kind: "server", name: "Linear", detail: "" },
    when: "When a server you added needs your sign-in before its tools work.", steps: [step("Turn it on"), step("Sign in", { detail: "Sign in on the page that opened.", open: { kind: "url", target: "about:blank", label: "Open the page" } })], fails: "Linear didn't answer.",
  },
  {
    feature: "extension", title: "Add Sentry", explain: "It's added to every chat, for every agent.", why: "The crash reports you mean are there.", accept: "Add", undo: "Remove", mark: { kind: "server", name: "Sentry", detail: "" },
    when: "When an extension Brigadier offers would do what the task needs.", steps: [step("Add it"), step("Sign in", { detail: "Sign in on the page that opened.", open: { kind: "url", target: "about:blank", label: "Open the page" } })],
  },
  {
    feature: "connectors", title: "Let agents use your account's connectors", explain: "The services you connected in your agents' own accounts work in Brigadier's chats.", why: "Your calendar is connected there.", accept: "Turn on", undo: "Turn off",
    when: "When the task needs a service you connected in an agent’s own account.", steps: [step("Turn on account connectors")],
  },
  {
    feature: "awake", title: "Keep this computer awake", explain: "Long work goes on while you're away.", why: "This will run for about two hours.", accept: "Turn on", undo: "Undo",
    when: "When long work would stop if this computer went to sleep.", steps: [step("Keep it awake")],
    fields: [field("mode", "When", "choice", "work", { options: [{ value: "work", label: "While agents work" }, { value: "always", label: "Always" }] })],
  },
  {
    feature: "dictation", title: "Turn on dictation", explain: "Speak instead of typing. Your voice never leaves this computer.", why: "You asked to talk instead of typing.", accept: "Turn on", undo: "Turn off", keeps: "The speech model stays, ready for next time.",
    when: "When you ask to speak instead of typing.", steps: [step("Turn on dictation"), loads("Get the speech model")], fails: "The download stopped. Check your connection.",
  },
  {
    feature: "mockups", title: "Turn on Mockups", explain: "Agents draw a few looks side by side, and you pick one.", why: "You asked to see a few looks first.", accept: "Turn on", undo: "Turn off", keeps: "Mockups already drawn stay.",
    when: "When you ask to see looks before anything is built.", steps: [step("Turn on Mockups")],
  },
  {
    feature: "phone", title: "Pair your phone", explain: "See your chats and answer agents from your iPhone. It's private between the two.", why: "You said you’re leaving, and this will need an answer later.", accept: "Pair",
    when: "When you want to follow or answer chats away from this computer.", steps: [step("Turn on phone connections"), step("Scan the code with your phone", { detail: "Scan the code with your phone's camera.", open: { kind: "dialog", target: "phone", label: "Show the code" } })],
  },
  {
    feature: "overnight", title: "Let this chat work overnight", explain: "The agent plans with you first, then works while you're away and leaves a report.", why: "This is a night’s work.", accept: "Turn on", undo: "Turn off",
    when: "When you ask an agent to go on while you sleep.", steps: [step("Turn on Overnight")],
  },
];

const SUGGESTIONS: Kind[] = [
  {
    feature: "schedule", title: "Do this on a schedule", explain: "Each run starts by itself and shows up under Scheduled.", why: "You asked for the tide report three mornings in a row.", accept: "Schedule", undo: "Undo", keeps: "Chats it already ran stay.", result: "Weekdays at 09:00",
    when: "When you ask for the same thing again and again.",
    fields: [
      field("name", "Name", "text", "Tide report"),
      field("repeat", "How often", "choice", "weekdays", { options: repeats.map(([value, label]) => ({ value, label })) }),
      field("days", "Days", "days", "1,3,5", on("weekly")),
      field("day", "Day of the month", "text", "1", { hint: "1 to 28", ...on("monthly") }),
      field("date", "Date", "date", "", on("once")),
      field("minute", "Minutes past", "text", "0", { hint: "0 to 59", ...on("hourly") }),
      field("time", "Time", "time", "09:00", on("daily", "weekdays", "weekly", "monthly", "once")),
      field("task", "What each run does", "long", "Read today’s tides for Whitby and write a short report."),
    ],
  },
  {
    feature: "pin", title: "Keep the tide page at hand", explain: "It goes to Favorites, at the top of the sidebar.", why: "You’ve opened it five times today.", accept: "Add to Favorites", undo: "Undo", result: "In Favorites", fields: [field("name", "Name", "text", "Tide page")],
    when: "When you keep going back to the same page.",
  },
  { feature: "peek", title: "Look at the tide page", explain: "It floats over the app. Close it and you're back where you were.", why: "It’s ready to look at.", accept: "Open", result: "Opened", when: "When a quick look at a page is enough." },
  {
    feature: "folder", title: "Follow your pull requests", explain: "A folder in the sidebar that keeps itself up to date.", why: "You asked about your open pull requests twice today.", accept: "Add folder", undo: "Undo", result: "Added", fields: [field("name", "Name", "text", "Pull requests")],
    when: "When you keep asking how your pull requests stand.",
  },
  {
    feature: "note", title: "Keep this as a note", explain: "It goes to this project's notes, where every chat can read it.", why: "You’ll want this next time too.", accept: "Save note", undo: "Undo", result: "Saved", fields: [field("title", "Title", "text", "How the tide data is laid out"), field("text", "Note", "long", "Heights are in metres above chart datum. Times are UTC.")],
    when: "When something worth keeping came up in the chat.",
  },
];

const label = { open: "Open", wrong: "Not accepted", running: "Running", waiting: "Waiting", failed: "Failed", done: "Done", declined: "Not now", undone: "Undone", gone: "Gone" };
type State = keyof typeof label;

/** The card as Rust has it `at` a step: the ones before are done. */
function offerIn(kind: Kind, id: string, state: State, at = Math.max(0, (kind.steps ?? []).findIndex((each) => (state === "waiting" ? each.wait : state === "running" ? each.loads : each.wait || each.loads)))): Offer {
  const on = state === "running" || state === "waiting" || state === "failed";
  const fails = kind.fails ?? "It didn't work.";
  return {
    id: `offer-${id}`, feature: kind.feature, need: kind.need ?? "setup", title: kind.title, mark: kind.mark, why: kind.why, explain: kind.explain, accept: kind.accept, keeps: kind.keeps, fields: kind.fields ?? [],
    state: state === "wrong" ? "open" : state === "waiting" ? "running" : state,
    error: state === "wrong" ? kind.wrong : state === "failed" ? fails : null,
    result: state === "done" ? (kind.result ?? "Ready") : null,
    undo: state === "done" ? kind.undo : null,
    next: kind.next,
    steps: (kind.steps ?? []).map((each, n) => ({
      id: `step-${n}`,
      label: each.label,
      ...(state === "done" || (on && n < at) ? { state: "done" } : !on || n > at ? { state: "todo" } : state === "failed" ? { state: "failed", detail: fails } : state === "waiting" ? { state: "waiting", ...each.wait } : { state: "running", progress: each.loads ? 0.42 : null }),
    })),
  };
}

/** Cards of a chat, put up one after another, each worked through by itself. */
function Offers({ kinds, state, go, id }: Shown & { kinds: Kind[] }) {
  const up = useRef([...kinds]);
  const row = (at: number, next: State, step?: number) => ({ kind: "offer" as const, offer: offerIn(up.current[at]!, `${id}-${at}`, next, step) });
  const store = useChat(id, kinds.map((_, at) => row(at, state as State)));
  // One run of a card's steps at a time: Cancel, or leaving the entry, stops it.
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  useStart(() => () => timers.current.forEach(clearTimeout));
  const after = (at: number, ms: number, then: () => void) => (clearTimeout(timers.current.get(at)), timers.current.set(at, setTimeout(then, ms)));
  const put = (at: number, next: State, step?: number) => {
    store.set(changed(at, row(at, next, step)));
    if (at === 0) go(next);
  };
  const work = (at: number, n: number) => {
    const steps = up.current[at]!.steps ?? [];
    const now = steps[n];
    if (!now && n) return put(at, "done");
    put(at, "running", n);
    after(at, now?.loads ? STEP_MS * 2 : STEP_MS, () => {
      if (!now?.wait) return now ? work(at, n + 1) : put(at, "done");
      put(at, "waiting", n);
      // One of the app's own dialogs is open over it: only the user ends that (ENDS).
      if (now.wait.open?.kind !== "dialog") after(at, AWAY_MS, () => work(at, n + 1));
    });
  };
  useStart(() =>
    onAnswered((command) =>
      store.get().items.forEach((item, at) => {
        const n = item.kind === "offer" ? item.offer.steps.findIndex(({ state, open }) => state === "waiting" && open?.kind === "dialog" && command.startsWith(ENDS[open.target]!)) : -1;
        if (n >= 0) work(at, n + 1);
      }),
    ),
  );
  useRun(`offer ${id}`, ([, , card, act]) => {
    if (card === "raise") {
      const at = up.current.push(SETUP.find((each) => each.feature === act)!) - 1;
      store.set((was) => ({ ...was, items: [...was.items, { id: `${id}:${at}`, turnId: `${id}:turn`, n: at + 1, ...row(at, "open") } as Item] }));
      return { id: `offer-${id}-${at}` };
    }
    const at = Number(card!.slice(card!.lastIndexOf("-") + 1));
    clearTimeout(timers.current.get(at));
    const item = store.get().items[at];
    const failed = item?.kind === "offer" ? item.offer.steps.findIndex((each) => each.state === "failed") : -1;
    if (act === "accept" || act === "retry") work(at, Math.max(0, failed));
    else put(at, act === "decline" ? "declined" : act === "cancel" ? "open" : "undone");
    return {};
  });
  return <Rows source={store} />;
}

/** The setup card a notice's button puts up. */
export const Raised = ({ id, feature, title }: { id: string; feature: string; title?: string }) => <Offers id={id} kinds={[SETUP.find((each) => each.feature === feature && (!title || each.title.includes(title)))!]} state="open" go={() => {}} />;

const GOES = "Folds to one line once done or turned down.";
function entryOf(kind: Kind): Entry {
  const states = (Object.keys(label) as State[]).filter(
    (state) => (state !== "wrong" || kind.wrong) && (state !== "waiting" || kind.steps?.some((each) => each.wait)) && (state !== "undone" || kind.undo),
  );
  return { name: kind.title, when: `${kind.when} ${GOES}`, states: states.map((state) => [state, label[state]]), Show: (shown) => <Offers kinds={[kind]} {...shown} /> };
}

const TOGETHER = [SETUP[7]!, SETUP[13]!, SETUP[15]!];

export const setups: Group = {
  id: "setup",
  name: "Setup cards",
  entries: [...SETUP.map(entryOf), { name: "Several at once", when: "When the task needs more than one thing set up. Each folds to a line of its own; the box goes with the last.", Show: (shown) => <Offers kinds={TOGETHER} {...shown} state="open" /> }],
};
export const suggestions: Group = { id: "suggestions", name: "Suggestion cards", entries: SUGGESTIONS.map((kind) => entryOf({ ...kind, need: "suggestion" })) };
