// How the sessions list is laid out, the desktop's View menu (sidebar/view.tsx): by projects or by sessions, sorted by
// your last message or last activity, and which projects (and the chats without one) it shows [phone-polish D33, D34].
// Kept in a file of the phone's own, so it lasts across launches.
import { File, Paths } from "expo-file-system";
import { store } from "../../../app/shared/store";

export type View = { grouping: "projects" | "sessions"; sort: "sent" | "updated"; hidden: string[]; hideChats: boolean };

const DEFAULT: View = { grouping: "projects", sort: "sent", hidden: [], hideChats: false };
const file = new File(Paths.document, "list-view.json");

function read(): View {
  try {
    return { ...DEFAULT, ...(file.exists ? JSON.parse(file.textSync()) : {}) };
  } catch {
    return DEFAULT;
  }
}

export const view = store<View>(read());
view.subscribe(() => {
  try {
    file.write(JSON.stringify(view.get()));
  } catch (e) {
    console.warn("list view:", e);
  }
});

/** Changes part of the view. */
export const setView = (part: Partial<View>) => view.set({ ...view.get(), ...part });
