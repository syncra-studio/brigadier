// Spaces and folders: a space is made by the user and holds the projects they put in it and its chats, loose ones (in no
// project) too. A folder groups chats inside a space. Rust keeps both in `spaces.json` and alone decides what is where;
// every change is pushed to every window in the list frames, before its reply.

/** A space; the list's order is the foot's. There is always one: the first run makes Default, holding everything. */
export type Space = {
  id: string;
  name: string;
  /**
   * `emoji:<it>`, `glyph:<name>` (one of the app's icons), `image:<file>` (shown from `/space-icon/<id>/<file>`), or
   * null. To set an image, send `image:<its full path>`: Rust copies it in and drops it with the space.
   */
  icon?: string | null;
  /** A place in the project colours; null: its name's. */
  colour?: number | null;
  /** How strongly its colour tints the window, 0 to 100 (theme.css's [data-tint]); null: 100. */
  intensity?: number | null;
  /** A hue of its own, 0 to 359, picked on the theme's pad: the window takes it in place of `colour`'s, as calm. */
  hue?: number | null;
  /** How far its colour is mixed into black, 0 to 100, to a soft near-black; null: 0. */
  depth?: number | null;
  /** The GitHub account and browser profile its projects with no pick of their own use; its loose chats' tabs open in the profile. */
  github_account?: string | null;
  browser_profile?: string | null;
  /** Its Chats group closed. */
  folded?: boolean;
  /** What its list shows under its folders: its chats by where they stand, or by project; none: "inbox". */
  view?: "inbox" | "projects" | null;
  /** The live folders it hides of those that show by themselves. */
  hidden_live?: Live["kind"][];
};

/**
 * A folder of chats. `project`: the one project whose chats it takes, null: any of its space's. `parent`: the folder it
 * is inside, null at the top of its space. `place` sorts it among the folders and chats beside it (a key as a row's
 * `placed ?? sent`); it only changes by a drag. `open` is the same in every window.
 */
/**
 * `pinned`: when it was pinned, its order among its space's pinned (high first); null: not pinned. `live`: what fills
 * it, nothing else goes in: a schedule's runs (Rust puts each new one in), or its space's pull requests waiting on you.
 */
export type Folder = { id: string; name: string; space: string; project: string | null; parent: string | null; place: number; open: boolean; pinned?: number | null; live?: Live | null };
export type Live = { kind: "runs"; schedule: string } | { kind: "pulls" };

/** Which pull requests a folder of them searches for: review waiting on you or your team, yours, any you're in, every one in scope. */
export type PullFilter = "review" | "authored" | "involved" | "all";
/** Which pull request states a live folder includes. */
export type PullState = "open" | "closed" | "merged";
/** How one stood when it was dismissed: it shows again once something here is worse or new (live-folders.ts). */
export type DismissedPr = { atMs: number; head?: string | null; failed: number; conflicts: boolean; unresolved: number };
/** What a pull requests folder lists; `dismissed` by `host/owner/name#n`. */
export type PullFolderPrefs = {
  filter: PullFilter;
  includeDrafts: boolean;
  /** Defaults to `["open"]` when omitted in older saved data. */
  states?: PullState[];
  /** Search text and host qualifiers kept for this folder. */
  query?: string;
  /** Project scope: null/undefined = this space's projects, "all" = all repositories, or a project id. */
  project?: string | null;
  /** Connected host account login, or null/undefined for all accounts. */
  account?: string | null;
  dismissed: Record<string, DismissedPr>;
};

/** Where a folder goes: `folder add` and `folder move` take it as JSON. */
export type FolderSpot = Pick<Folder, "space" | "project" | "parent" | "place">;

/** Ids made here, so a new space or folder shows at once and settles by it. */
const fresh = (kind: string) => `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
export const newSpaceId = () => fresh("sp");
export const newFolderId = () => fresh("f");

// What a row and a project say of it (rows.ts): `Row.space`, the space it shows in (its project's, a loose chat's own);
// `Row.within`, the folder it is in or null; `Project.space`; `Project.folded`, its group closed.
//
// Rust's rules, the app never works these out:
// - A project is in one space. Its chats follow it; only a loose chat moves between spaces alone.
// - A folder takes any chat of its space, loose or in a project; one tied to a project takes that project's chats only.
// - A chat that leaves its folder's reach (its project or itself moved to another space, or joined another project)
//   leaves the folder. A project's folders move with it.
// - Deleting a folder moves its chats and folders up a level. Deleting a space moves all it holds to the space before
//   it (the first one's: to the next); the only space can't be deleted.
// - A chat archived or deleted, a project removed, drop out by themselves.

/**
 * `run [...]`, each answering `{ ok, rev }` after the push:
 *   ["space", "add", <Space json>, <project id>...]   made, those projects moved in
 *   ["space", "edit", id, <partial Space json>]          All spaces' look too, by its id; `off` takes it away or brings it back
 *   ["space", "order", id...]                 ["space", "delete", id]
 *   ["space", "icon", id]                     its picked image, for the phone: `{ ok, icon: { kind, data } | null }`
 *   ["space", "put", <space id>, "project" | "chat", id]     a project, or a loose chat, into a space
 *   ["space", "fold", <project id>, "on" | "off"]            a project's group, closed or open
 *   ["folder", "add", <{ id, name, live? } & FolderSpot json>, <chat id>...]     made holding those chats;
 *                                                        a runs one goes in its schedule's project, holding its runs
 *   ["folder", "edit", id, <{ name?, open? } json>]          ["folder", "move", id, <FolderSpot json>]
 *   ["folder", "delete", id]
 *   ["folder", "put", <folder id> | "--out", <chat id>...]   chats into a folder, or out to its level's list
 *   ["folder", "pulls", <folder or space id, ALL_SPACES too>, "filter", <PullFilter>] | [.., "drafts", "on" | "off"]
 *     | [.., "dismiss", <ref>, "--head"?, "--failed"?, "--conflicts"?, "--unresolved"?] | [.., "restore", <ref> | "all"]
 * A chat's order beside its neighbours stays `place` (sessions' own). A new loose chat says where it starts with
 * `start … --space <id>`; without it, or with a space that's gone, it's the first space's.
 */
export type SpacesReply = { ok: true; rev: number } | { ok: false; error: string };

/** All spaces, every space's projects and chats together: its id, never a space's. Things always go in a space of the user's. */
export const ALL_SPACES = "all";
/** Its look and view, kept as a space's; `off`: the user took it away, and nothing of it shows till they bring it back. */
export type AllSpaces = Space & { off?: boolean };

/** What the app holds of them, as the list frames carry it. `inbox`: All spaces, called the Inbox once; none from an older daemon. */
export type SpacesHeld = {
  spaces: Space[];
  inbox?: AllSpaces;
  folders: Folder[];
  /** By the kept folder's id, or its space's (ALL_SPACES too) for the one that shows by itself; none kept is the default. */
  pullPrefs?: Record<string, PullFolderPrefs>;
};

/** A list frame's `spaces`, `inbox`, `folders` and `pull_prefs` are each whole whenever one changed, the first frame's always. */
export function applySpacesFrame(frame: Record<string, any>, held: SpacesHeld): SpacesHeld {
  if (!frame.spaces && !frame.inbox && !frame.folders && !frame.pull_prefs) return held;
  return {
    spaces: (frame.spaces as Space[] | undefined) ?? held.spaces,
    inbox: (frame.inbox as AllSpaces | undefined) ?? held.inbox,
    folders: (frame.folders as Folder[] | undefined) ?? held.folders,
    pullPrefs: (frame.pull_prefs as SpacesHeld["pullPrefs"]) ?? held.pullPrefs,
  };
}
