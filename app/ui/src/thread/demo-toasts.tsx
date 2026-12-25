// The Cards page: the small messages at the top of the window, by where they come from, each shown by the app's own call with the app's own words.
import { showToast } from "../components/toast";
import { captureFailed } from "../device/capture";
import { DEVICE_WORDS } from "../../../shared/device";
import { FILE_WORDS } from "../../../shared/files";
import { NOTE_WORDS } from "../../../shared/notes";
import { OFFER_WORDS } from "../../../shared/offer-state";
import { PIN_WORDS } from "../../../shared/pins";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import { keptWords } from "../../../shared/session/actions";
import { redoneWords, REWIND_WORDS, rewoundWords } from "../../../shared/session/rewind";
import { VOICE_WORDS } from "../../../shared/session/voice";
import { type Entry, type Group, Press } from "./demo-parts";

type Said = Parameters<typeof showToast>[1];
/** What happened, in plain words, then the message it gives: words, or what shows it. */
type Told = readonly [happened: string, words: string | (() => unknown), said?: Said];
const nothing = () => {};
const act = (label: string, run: () => unknown = nothing) => ({ label, run: () => void run() });
const good: Said = { tone: "success" };
const bad: Said = { tone: "error" };

const told = (name: string, when: string, all: readonly Told[]): Entry => ({
  name,
  when,
  Show: () => (
    <div className="flex flex-wrap gap-2">
      {all.map(([happened, words, said]) => (
        <Press key={happened} label={happened} go={() => void (typeof words === "string" ? showToast(words, said) : words())} />
      ))}
    </div>
  ),
});

const UNREACHED = "GitHub didn’t answer";
const deleted = () => showToast("Deleted 2 branches", { actions: [act("Undo", () => showToast("Put back 2 branches"))] });

export const toasts: Group = {
  id: "toasts",
  name: "Small messages",
  entries: [
    told("The four kinds", "At the top of the window after something you did. A message goes after 4 seconds, later while the pointer is on it. An error ends with Report.", [
      ["Plain", "Copied path"],
      ["Went well", "Branch updated", good],
      ["Went wrong", `Couldn't update the branch: ${UNREACHED}`, bad],
      ["Stays until closed", "An older Brigadier is still running in the background. Stop it to use this build.", { stays: true }],
    ]),
    told("The app itself", "When the app starts, comes back from a crash or can’t do what you pressed yet.", [
      ["The window came back", "The window stopped unexpectedly and reloaded. Your chats kept running."],
      ["Pressed while cut off", "Reconnecting…"],
      ["A closed tab’s chat still works", "Still running. Reopen it from the sidebar."],
      ["Nothing to copy", "Nothing to copy here", { id: "copied" }],
      ["Feedback sent while hidden", "Feedback sent · #12", { tone: "success", actions: [act("Open")] }],
      ["Feedback not sent", "Your feedback didn't send. Your note is kept.", { tone: "error", report: false, actions: [act("Open")] }],
    ]),
    told("Chats", "After something you did in a chat or its menu.", [
      ["Went back, files too", rewoundWords({ restored: 3 }, true), { tone: "success", actions: [act(REWIND_WORDS.redo, () => showToast(redoneWords({ ok: true, undone: 3 }), good))] }],
      ["Went back, words only", rewoundWords({}, false), good],
      ["Putting files back", REWIND_WORDS.puttingBack, { stays: true }],
      ["Archived, a branch kept", keptWords(new Set(["tide-chart"]))],
      ["A favorite wasn’t saved", PIN_WORDS.failed("it failed"), bad],
      ["Checking a tool", OFFER_WORDS.checking, { stays: true }],
      ["Compact before any message", "Send a message before compacting."],
      ["Can’t read aloud", "Couldn't read this aloud. Your computer may have no voice for it.", { tone: "error", report: false }],
      ["Microphone refused", VOICE_WORDS.denied, { tone: "error", actions: [act(VOICE_WORDS.openSettings)] }],
      ["Words not heard", VOICE_WORDS.failed, bad],
      ["Schedule’s place can’t change", SCHEDULE_WORDS.alwaysCopy],
    ]),
    told("Pull requests", "After you press something on a pull request.", [
      ["Created", "Created PR #42 for tide-chart", { tone: "success", actions: [act("Open PR in browser")] }],
      ["Tied to the chat", "Pull request associated with this chat", { actions: [act("Undo")] }],
      ["Branch brought up to date", "Branch updated", good],
      ["Checks run again", "Re-running Tests"],
      ["Checks not run again", `Couldn't re-run · ${UNREACHED}`, bad],
    ]),
    told("Projects and branches", "After you remove a project or clean up its branches.", [
      ["Project removed", "Removed “Tides”"],
      ["Removed, branches kept", "Removed “Tides”. 2 branches with work that never landed were kept.", { actions: [act("Show")] }],
      ["Branches deleted", deleted],
      ["Some couldn’t be deleted", "Kept 1 branch: tide-chart is open in another folder", { tone: "error", stays: true }],
      ["Couldn’t be removed", "Couldn't remove “Tides”, so it stays: a chat is still working", { tone: "error", stays: true, actions: [act("Retry")] }],
      ["Pick a project first", "Pick a project to open its simulators."],
    ]),
    told("Browser", "After you use the browser’s own buttons, or bring data in.", [
      ["Element picked", "Added pick of Buy button to chat"],
      ["Picture taken", "Screenshot added to chat", { actions: [act("View")] }],
      ["Whole page copied", "Copied the whole page"],
      ["No chat to add to", "There is no chat open to add it to.", bad],
      ["Profile switched", "New tabs in this chat open in Work"],
      ["Data brought in", "Data imported from Browser One"],
      ["Import stopped", "Import cancelled"],
    ]),
    told("Passwords", "After you save, fill or copy something from the vault.", [
      ["Saved", "Saved to Brigadier Vault"],
      ["Changed", "Password updated in Brigadier Vault"],
      ["Filled", "Filled sam@example.com"],
      ["Half filled", "Filled the username. Fill again when the page asks for the password."],
      ["No field for the code", "No code field on this page. Copied the code, good for 21s", { id: "copied" }],
      ["Copied", "Copied password", { id: "copied" }],
      ["Exported", "Exported 41 items. Delete the file once you're done with it."],
      ["Passkey saved", "Passkey saved to Brigadier Vault"],
    ]),
    told("Devices", "After you use a simulator or a phone.", [
      ["Added a file", DEVICE_WORDS.added, good],
      ["Its clipboard copied", DEVICE_WORDS.gotClipboard],
      ["Your clipboard sent", DEVICE_WORDS.sentClipboard],
      ["Device made", "Created iPhone 17", good],
      ["Device deleted", "Deleted iPhone 17", good],
      ["Screenshot not saved", () => captureFailed("d-1", false, "the disk is full")],
      ["Recording not saved", () => captureFailed("d-1", true, "the disk is full")],
      ["Shut down failed", "The simulator didn’t answer", bad],
    ]),
    told("Files, notes and settings", "After you open a file, write a note or change a setting.", [
      ["No app for a file", "Couldn't open this file. Your computer may have no app for it.", { tone: "error", report: false }],
      ["File is gone", FILE_WORDS.gone, { tone: "error", report: false }],
      ["Picture not copied", "Could not copy image", bad],
      ["Wrong kind of picture", NOTE_WORDS.kinds, bad],
      ["Space freed", "Freed 2.4 GB"],
      ["Not all freed", "Freed 1.1 GB. Couldn't free up Tide tables", bad],
      ["Agent updated", "Agent A updated"],
    ]),
  ],
};
