// The Cards page: what an agent asks the user to allow, and its questions.
import type { PendingApproval, PendingQuestion } from "../../../shared/cards";
import { useRun } from "./demo-daemon";
import { Asked, type Entry, type Group, picture, type Shown, Still } from "./demo-parts";
import type { Item } from "./item";

const files = import.meta.glob<{ id: string }[]>("../../../shared/samples/{approval,question}-cards.json", { eager: true, import: "default" });
const samples = <T,>(name: string) => new Map((files[`../../../shared/samples/${name}-cards.json`] as unknown as (T & { id: string })[]).map((each) => [each.id, each]));
const APPROVALS = samples<PendingApproval>("approval");
const QUESTIONS = samples<PendingQuestion>("question");

const REFUSED = "The agent stopped before this was answered.";
const ASKED = [["ask", "Asking"], ["refused", "Answer fails"]] as const;

function approval(name: string, when: string, id: string, more: Partial<PendingApproval> = {}): Entry {
  const Show = ({ state, id: chat }: Shown) => <Asked id={chat} approval={{ ...APPROVALS.get(id)!, ...more, id: `${id}-${chat}` }} refuse={state === "refused" ? REFUSED : undefined} />;
  return { name, when, states: ASKED, Show };
}

const PLAN_STATES = [["ask", "Ready to build"], ["review", "Under review"], ["yours", "Review waits for you"], ["revising", "Being changed"], ["refused", "Answer fails"]] as const;
function PlanCard({ state, id }: Shown) {
  const more: Partial<PendingApproval> =
    state === "review" || state === "yours"
      ? { review: { by: `${id}-reviewer`, name: "Second opinion", waits: state === "yours" }, reviewed: undefined }
      : state === "revising"
        ? { revising: true, reviewed: undefined }
        : {};
  return <Asked id={id} approval={{ ...APPROVALS.get("pa-plan")!, ...more, id: `plan-${id}` } as PendingApproval} refuse={state === "refused" ? REFUSED : undefined} />;
}

const FORMS = [["login", "A sign-in"], ["secret", "A key"], ["card", "A payment card"], ["fails", "Saving fails"]] as const;
function SecureCard({ state, id }: Shown) {
  useRun("browser - credentials save", () => (state === "fails" ? { ok: false, error: "This computer’s safe storage is locked." } : { item: { id: "saved-1" } }));
  const kind = state === "fails" ? "login" : state;
  const reason = { login: "Sign in to the staging site", secret: "The weather service’s API key", card: "Pay for the domain" }[kind];
  return <Asked id={id} approval={{ id: `browser-secret-${id}`, action: "browser", reason: reason!, input: JSON.stringify({ secureForm: true, kind, origin: kind === "login" ? "staging.example.com" : undefined, label: kind === "login" ? undefined : "Work" }) }} />;
}

const AFTER = [["approved", "Allowed"], ["denied", "Denied"], ["withdrawn", "Taken back"], ["cut", "Agent stopped"], ["parent", "By its lead"], ["review", "By a reviewer"]] as const;
function Answered({ state, id }: Shown) {
  const how = (state === "cut" ? { decision: "withdrawn", cut: true } : state === "parent" || state === "review" ? { decision: "approved", to: state, by: state } : { decision: state }) as Pick<Extract<Item, { kind: "approval" }>, "decision" | "to" | "by" | "cut">;
  return <Still id={id} items={["pa-command", "pa-network", "pa-land"].map((each) => ({ kind: "approval", request: APPROVALS.get(each)!, ...how }))} />;
}

export const asks: Group = {
  id: "approvals",
  name: "Asking to allow",
  entries: [
    approval("Run a command", "When the agent wants to run a command this chat’s permission doesn’t cover. Goes once you answer, or when the turn ends.", "pa-command"),
    approval("Change files", "When the agent wants to change files outside what it may. Goes once you answer, or when the turn ends.", "pa-edit"),
    approval("Reach a website", "When a command wants to reach a site that isn’t on this chat’s list. Goes once you answer.", "pa-network"),
    approval("Get more access", "When the agent’s own tool asks for something else, such as your keychain. Goes once you answer.", "pa-permission"),
    { name: "Build a plan", when: "When the agent finishes a plan and waits for your go. Goes once you say Build it, or say what to change.", states: PLAN_STATES, Show: PlanCard },
    approval("Land a change", "When an agent wants to put its finished work on your branch. Goes once you answer.", "pa-land"),
    approval("Send a message", "When the agent wants to write to another chat. Goes once you answer.", "pa-message"),
    approval("Act in the browser", "When the agent is about to pay, send or sign in on a web page. Goes once you answer.", "pa-browser"),
    approval("Use an app", "When the agent first wants to use an app on this computer. Goes once you answer, for the rest of the chat.", "pa-computer"),
    approval("Use an app, asked in the chat", "When the agent asks for one app by name: its row in the chat answers too. Goes once you answer.", "pa-computer", {
      action: "app", reason: null, input: "/System/Applications/Notes.app", body: "To copy the shopping list", grant: { scope: "tool", pattern: "Notes" },
    }),
    approval("Use a simulator", "When the agent first wants to use a phone or tablet drawn on this computer. Goes once you answer, for the rest of the turn.", "pa-computer", {
      id: "pa-simulator", action: "simulator", reason: "Use iPhone 17?", body: "To check the sign-in page",
    }),
    approval("Use a worker’s other tool", "When a worker asks through its lead, with its name on the card. Goes once you answer.", "pa-other"),
    { name: "Type a secret", when: "When the agent needs a sign-in, a key or a card. You type it here and the agent never sees it. Goes once saved or turned down.", states: FORMS, Show: SecureCard },
    { name: "After an answer", when: "What stays in the chat once a request was answered, or taken back.", states: AFTER, Show: Answered },
  ],
};

const question = (name: string, when: string, make: () => Omit<PendingQuestion, "id">): Entry => ({
  name,
  when,
  states: ASKED,
  Show: function Question({ state, id }: Shown) {
    return <Asked id={id} question={{ ...make(), id: `question-${id}` }} refuse={state === "refused" ? REFUSED : undefined} />;
  },
});
const sample = (id: string) => () => QUESTIONS.get(id)!;

const SAID = [["answered", "Answered"], ["skipped", "Skipped"], ["withdrawn", "Taken back"]] as const;
function Said({ state, id }: Shown) {
  const how = state === "answered" ? { answer: "WebKit", answers: ["WebKit"] } : state === "skipped" ? { answer: "", answers: [null] } : { answer: null, withdrawn: true };
  return <Still id={id} items={[{ kind: "question", question: "Which browser should the tests run in?", options: ["Chromium", "Firefox", "WebKit"], request: QUESTIONS.get("pq-one")!, ...how }]} />;
}

export const questions: Group = {
  id: "questions",
  name: "Questions",
  entries: [
    question("One question", "When the agent needs a choice from you to go on. Goes once you pick, type or skip. Esc puts it aside.", sample("pq-one")),
    question("Pick several", "When more than one answer can be right. Goes once you send the marked ones.", sample("pq-multi")),
    question("Several questions", "When the agent asks a few things at once, one after another. Goes after the last answer.", sample("pq-round")),
    question("With pictures", "When you choose between looks the agent drew. Goes once you pick one.", () => ({
      items: [{ text: "Which look should the tide page have?", options: ["Calm", "Bold", "Dense"].map((name, at) => ({ label: `${"ABC"[at]} · ${name}`, letter: "ABC"[at], name, shot: picture(4 + at * 4) })), recommended: 0, multiSelect: false }],
    })),
    question("Only a text field", "When the agent asks something open. Goes once you write an answer or skip.", () => ({ items: [{ text: "What should the page be called?", options: [], recommended: null, multiSelect: false }] })),
    question("A worker that can’t start", "When a worker’s model isn’t there and Brigadier holds it for your choice. Goes once you pick one.", () => ({
      held: true,
      title: "Chart maker is held",
      items: [{ text: "Its model has reached its limit. What should it use?", options: [{ label: "The next model in line" }, { label: "Wait for the limit to reset" }, { label: "Other…", field: "Name a model" }], recommended: 0, multiSelect: false }],
    })),
    { name: "After an answer", when: "What stays in the chat once a question was answered, skipped or taken back.", states: SAID, Show: Said },
  ],
};
