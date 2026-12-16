// A session PR can ask to open another chat; the shared navigation owner consumes this request.
import { store } from "../../../app/shared/store";
import { focus } from "../link";
export const prChat = store<{ id: string; title: string } | null>(null);
export const prPage = store(false);
/** The pull request the page opens on, where a live folder's row was tapped. */
export const prTarget = store<string | null>(null);
export const goPrChat = (id: string, title: string) => prChat.set({ id, title });
/** Opens one on the PR page, as the computer `mac` reads it. */
export const openPr = (mac: string, ref: string) => {
  focus(mac);
  prTarget.set(ref);
  prPage.set(true);
};
