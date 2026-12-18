// Each computer's project logos, kept for good on the device so a badge draws its logo on the first frame, before any
// sign-in [D27 D98]: under Paths.document (iOS never purges it), one folder per computer, the image itself beside a small
// index.json of project → pick, kind, file and hash. Written as each comes, read in memory after the first. A space's
// picked image is kept beside them, by its own id.
import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import type { Project } from "../../../app/shared/rows";
import { store } from "../../../app/shared/store";
import Notify from "../../modules/notify";
import { onForget } from "../cache";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { computers } from "../mac/mac";

/** A kept logo: the project's icon it was asked under (`pick`), its kind ("svg", "png"…), its file's name, a hash of its bytes. */
export type Logo = { pick: string; kind: string; file: string; hash: string };
type Index = Record<string, Logo>;

const top = new Directory(Paths.document, "project-logos");
const dirOf = (pk: string) => new Directory(top, encodeURIComponent(pk));
const indexFile = (pk: string) => new File(dirOf(pk), "index.json");
const indexes = new Map<string, Index>();
const svgs = new Map<string, string>();
const asking = new Map<string, Promise<void>>();
// Asked since its computer signed in: none kept for it is asked again only at the next sign-in.
const tried = new Set<string>();
/** Changes each time a logo is kept or forgotten, for `useSyncExternalStore` and the Live Activity. */
const changed = store(0);
export const subscribeLogos = changed.subscribe;
let notifyQueued = false;
function bumpChanged() {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    changed.set(changed.get() + 1);
  });
}

function indexOf(pk: string): Index {
  let index = indexes.get(pk);
  if (!index) {
    index = {};
    try {
      if (indexFile(pk).exists) index = JSON.parse(indexFile(pk).textSync()) as Index;
    } catch (e) {
      console.warn("logos read:", e);
    }
    indexes.set(pk, index);
  }
  return index;
}

/** The pick a logo is asked under: none, or a picked image; an emoji or a tag needs none. */
const pickOf = (project: Pick<Project, "icon">) => (!project.icon || project.icon.startsWith("image:") ? (project.icon ?? "") : null);

/** The computer a project is on: its own, else the one in front if it has it, else any that does. */
export function macOf(project: Pick<Project, "id"> & { mac?: string }) {
  if (project.mac) return project.mac;
  const all = computers.get();
  const has = (pk: string) => all[pk]?.projects.some((each) => each.id === project.id) || !!indexOf(pk)[project.id];
  return has(macNow()) ? macNow() : (Object.keys(all).find(has) ?? macNow());
}

/** Project `id`'s kept logo on computer `pk` for its current pick, or null: a sync read, the same object till it changes. */
export function getProjectLogo(pk: string, project: Pick<Project, "id" | "icon">): Logo | null {
  const pick = pickOf(project);
  const logo = pick === null ? undefined : indexOf(pk)[project.id];
  return logo && logo.pick === pick ? logo : null;
}

/** A kept logo's file, as a `file://` URI. */
export const logoUri = (pk: string, logo: Logo) => new File(dirOf(pk), logo.file).uri;

/** A kept SVG's text, read once. */
export function logoSvg(pk: string, logo: Logo) {
  const key = `${pk}\n${logo.file}`;
  if (!svgs.has(key)) {
    try {
      svgs.set(key, new File(dirOf(pk), logo.file).textSync());
    } catch {
      return null;
    }
  }
  return svgs.get(key)!;
}

// The Live Activity card's copy of each logo, in the App Group the card shares (app.json, plugins/live-activity.js): a
// PNG by project id at its 18 pt badge at 3x, as the card reads nothing else and no SVG, in its computer's own folder
// (two computers' projects may share an id), named by the hex of its key as LiveActivityViews.swift's projectLogo reads
// it. A project new since the app last ran has none: the card draws its emoji or letters.
export const SHARED_PX = 54;
const hex = (pk: string) => Array.from(new TextEncoder().encode(pk), (b) => b.toString(16).padStart(2, "0")).join("");
const sharedFile = (pk: string, id: string) => (Notify.logoFolder ? new File(Notify.logoFolder, hex(pk), `${id}.png`) : null);
/** SVG logos waiting to be drawn into their PNG (rows.tsx's LogoShots). */
export const svgShots = store<{ pk: string; id: string; xml: string; n: number }[]>([]);
let shotCount = 0;

/** Project `id`'s logo copied for the card, or its copy removed. */
async function share(pk: string, id: string, logo: Logo | null) {
  const file = sharedFile(pk, id);
  if (!file) return;
  try {
    if (!logo) return void (file.exists && file.delete());
    if (logo.kind === "svg") {
      const xml = logoSvg(pk, logo);
      if (xml) svgShots.set([...svgShots.get().filter((s) => s.pk !== pk || s.id !== id), { pk, id, xml, n: ++shotCount }]);
      return;
    }
    const image = await ImageManipulator.manipulate(logoUri(pk, logo)).renderAsync();
    const small = await ImageManipulator.manipulate(image).resize(image.width < image.height ? { width: SHARED_PX } : { height: SHARED_PX }).renderAsync();
    const png = await small.saveAsync({ format: SaveFormat.PNG });
    if (!file.parentDirectory.exists) file.parentDirectory.create({ intermediates: true });
    new File(png.uri).move(file, { overwrite: true });
  } catch (e) {
    console.warn("logos share:", e);
  }
}

/** An SVG logo drawn (`png`, base64; "" when it failed): kept for the card, and the next one's turn. */
export function svgShot(shot: { pk: string; id: string; xml: string }, png: string) {
  svgShots.set(svgShots.get().filter((s) => s !== shot));
  const file = sharedFile(shot.pk, shot.id);
  if (!file || !png) return;
  try {
    if (!file.parentDirectory.exists) file.parentDirectory.create({ intermediates: true });
    file.writeSync(png, { encoding: "base64" });
  } catch (e) {
    console.warn("logos share:", e);
  }
}

// FNV-1a over the base64 text: names the file, so an image changed is a new URI the image cache hasn't seen.
const hashOf = (text: string) => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
};

// The image first, then the index naming it, then the one it replaced: the index never names a file not there.
function save(pk: string, id: string, logo: Logo | null, data?: string) {
  if (!dirOf(pk).exists) dirOf(pk).create({ intermediates: true });
  const index = { ...indexOf(pk) };
  const was = index[id];
  if (logo && data !== undefined) new File(dirOf(pk), logo.file).writeSync(data, { encoding: "base64" });
  if (logo) index[id] = logo;
  else delete index[id];
  indexes.set(pk, index);
  indexFile(pk).writeSync(JSON.stringify(index));
  if (was?.file !== logo?.file) void share(pk, id, logo);
  if (was && was.file !== logo?.file) {
    svgs.delete(`${pk}\n${was.file}`);
    try {
      new File(dirOf(pk), was.file).delete();
    } catch {}
  }
  bumpChanged();
}

/**
 * Asks computer `pk` for a project's logo, as the desktop's `/project-icon/` gives it, and keeps it at once. Without
 * `fresh`, only when none is kept for its pick; a refusal, or none where one is kept, leaves the kept one.
 */
export function ensureProjectLogo(pk: string, project: Pick<Project, "id" | "icon">, fresh = false, of: "projects" | "space" = "projects"): Promise<void> {
  const pick = pickOf(project);
  if (pick === null || !computers.get()[pk]?.ready || (!fresh && getProjectLogo(pk, project))) return Promise.resolve();
  const key = `${pk}\n${project.id}\n${pick}`;
  if (!fresh && tried.has(key) && !asking.has(key)) return Promise.resolve();
  tried.add(key);
  if (!asking.has(key)) {
    asking.set(key, forMac(pk).run([of, "icon", project.id]).then((reply) => {
      const icon = reply.ok ? (reply.icon as { kind: string; data: string } | null) : undefined;
      const kept = getProjectLogo(pk, project);
      if (icon === undefined || (!icon && kept)) return;
      if (!icon) return void (indexOf(pk)[project.id] && save(pk, project.id, null));
      // The same bytes under a new pick: only the index changes.
      const hash = hashOf(icon.data);
      const was = indexOf(pk)[project.id];
      if (was?.hash === hash) return void (was.pick !== pick && save(pk, project.id, { ...was, pick }));
      save(pk, project.id, { pick, kind: icon.kind, file: `${hashOf(project.id)}-${hash}.${icon.kind}`, hash }, icon.data);
    }).catch((e) => console.warn("logos:", e)).finally(() => asking.delete(key)));
  }
  return asking.get(key)!;
}

// Each computer signed in: every project's logo asked again; a project's icon changed while in: its new one.
// Started by App, not on load: mac.ts reaches this file through pair.ts and liveActivity.ts before `computers` exists.
const live = new Set<string>();
const picks = new Map<string, string | null>();
export const keepLogos = () => {
  // The card's copies from before each computer had its own folder: gone, each copied again into its computer's.
  try {
    if (Notify.logoFolder && new Directory(Notify.logoFolder).exists) for (const old of new Directory(Notify.logoFolder).list()) if (old instanceof File) old.delete();
  } catch (e) {
    console.warn("logos tidy:", e);
  }
  return computers.subscribe(() => {
  const all = computers.get();
  for (const [pk, list] of Object.entries(all)) {
    if (!list.ready) {
      live.delete(pk);
      continue;
    }
    const fresh = !live.has(pk);
    live.add(pk);
    if (fresh) for (const key of [...tried]) if (key.startsWith(`${pk}\n`)) tried.delete(key);
    for (const project of list.projects) {
      const key = `${pk}\n${project.id}`;
      const pick = pickOf(project);
      const changedPick = picks.has(key) && picks.get(key) !== pick;
      if (changedPick || (fresh && !getProjectLogo(pk, project))) void ensureProjectLogo(pk, project, changedPick);
      // One kept before the card had copies: copied now.
      else if (fresh && !sharedFile(pk, project.id)?.exists) void share(pk, project.id, getProjectLogo(pk, project));
      picks.set(key, pick);
    }
    // Only an image needs asking for; a new one has a new name, so none is kept under it yet.
    for (const space of [...(list.spaces ?? []), ...(list.inbox ? [list.inbox] : [])]) if (space.icon?.startsWith("image:")) void ensureProjectLogo(pk, { id: space.id, icon: space.icon }, false, "space");
  }
  });
};

// Computer `pk` forgotten (cache.ts's forgetCache): none of its logos stay.
onForget.add((pk) => {
  indexes.delete(pk);
  svgShots.set(svgShots.get().filter((s) => s.pk !== pk));
  for (const key of [...svgs.keys()]) if (key.startsWith(`${pk}\n`)) svgs.delete(key);
  for (const key of [...picks.keys(), ...tried]) if (key.startsWith(`${pk}\n`)) (picks.delete(key), tried.delete(key));
  try {
    if (dirOf(pk).exists) dirOf(pk).delete();
    const shared = Notify.logoFolder ? new Directory(Notify.logoFolder, hex(pk)) : null;
    if (shared?.exists) shared.delete();
  } catch (e) {
    console.warn("logos forget:", e);
  }
  bumpChanged();
});
