import { showToast } from "../components/toast";
import { errorText, store } from "../onboarding/api";
import { shownSpace, spaceOf } from "../sidebar/active";
import { setSpaceHere } from "../sidebar/here";
import { cancelDraft, draftSpace } from "../sidebar/spaces";
import { ALL_SPACES } from "../../../shared/spaces";

/*
 * Space and project settings, one panel beside the sidebar: a space's page, a project's over the space it was opened
 * from, or, while there's a new space (draftSpace), its own over both. The window shows the space it's about, so that
 * space's colour is the one on screen.
 */

export type View = { kind: "space" | "project"; id: string };
type Shown = { views: View[]; /** Came back to its page, which slides in from the other side. */ back: boolean; /** The setting asked for. */ field: { name: string } | null };

export const panel = store<Shown>({ views: [], back: false, field: null });

const show = (views: View[], back = false, field?: string) => panel.set({ views, back, field: field ? { name: field } : null });
const top = () => panel.get().views.at(-1);
export const isOpen = () => draftSpace.get() !== null || panel.get().views.length > 0;

/** A space's settings, at `field`; another space's start over. */
export function openSpace(id: string, field?: string, back = false): void {
  if (draftSpace.get()) cancelDraft();
  setSpaceHere(id);
  show([{ kind: "space", id }], back, field);
}

/** A project's settings, at `field`, over its space's: All spaces' while that shows. */
export function openProject(id: string, field?: string): void {
  if (draftSpace.get()) cancelDraft();
  const space = shownSpace() === ALL_SPACES ? ALL_SPACES : spaceOf(id);
  if (space) setSpaceHere(space);
  show([...panel.get().views.filter((each) => each.id === space), { kind: "project", id }], false, field);
}

export function closePanel(): void {
  if (draftSpace.get()) cancelDraft();
  show([]);
}

/** Back, Escape: the page under this one, else closed. */
export function stepBack(): void {
  if (draftSpace.get()) return void (cancelDraft(), panel.set({ ...panel.get(), back: true, field: null }));
  show(panel.get().views.slice(0, -1), true);
}

/** The window shows `space`: the panel on another goes to it. `home` is the space its project is in. */
export function follow(space: string, home: string | undefined): void {
  const now = top();
  if (now && !draftSpace.get() && (now.kind === "space" ? now.id : home) !== space) show([{ kind: "space", id: space }]);
}

/** The project shown went to another space: the one under it follows. */
export function movedTo(space: string): void {
  if (shownSpace() === ALL_SPACES) return;
  setSpaceHere(space);
  panel.set({ ...panel.get(), views: panel.get().views.map((each) => (each.kind === "space" ? { ...each, id: space } : each)) });
}

type Failure = { why: string; again: () => void };
/** What Rust refused on the page shown, by its setting. */
export const failures = store<Record<string, Failure>>({});

const settle = (key: string, failure?: Failure) => {
  const { [key]: _, ...rest } = failures.get();
  failures.set(failure ? { ...rest, [key]: failure } : rest);
};
export const forgive = (owner: string, field: string) => settle(`${owner}.${field}`);
export const forget = (owner: string) => failures.set(Object.fromEntries(Object.entries(failures.get()).filter(([key]) => !key.startsWith(`${owner}.`))));

/** Saves `field` of `owner` (a space's or project's id): a refusal shows under it, or in a toast once its page is gone. */
export async function attempt(owner: string, name: string, field: string, send: () => Promise<unknown>): Promise<void> {
  const key = `${owner}.${field}`;
  settle(key);
  try {
    await send();
  } catch (cause) {
    const why = errorText(cause);
    if (top()?.id === owner) settle(key, { why, again: () => void attempt(owner, name, field, send) });
    else showToast(`Couldn't save ${name}'s settings: ${why}`, { tone: "error" });
  }
}
