import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { Plus } from "../icons";
import { Shapes } from "../icons/pins";
import { errorText } from "../onboarding/api";
import { blocked } from "../shell/titlebar";
import { PinButton } from "../sidebar/pin-menu";
import type { Part } from "../../../shared/plugins";
import { type Access, EVERYWHERE, matches, type Plugins, usePlugins } from "./plugins";
import { AddPage } from "./plugins-add";
import { ModPage, OwnCards, useMods } from "./plugins-brigadier";
import { firstOf, useOpenLists } from "./plugins-browse";
import { type AddFirst, AddDialog, draftOf, InstallDialog, ownDraft, StartDialog } from "./plugins-dialogs";
import { inSight } from "./plugins-glide";
import { panelsOf } from "./plugins-groups";
import { ItemPage } from "./plugins-item";
import { AddonMark } from "./plugins-marks";
import { type At, pluginsAt, pluginsRoute, toBrowse } from "./plugins-nav";
import { entryThing, fits, foundThing, isOn, justWords, needsYou, ownThing, partsOf, readOwn, type Thing } from "./plugins-things";
import { Beyond, NAME, Wall } from "./plugins-wall";
import { useYours } from "./plugins-yours";
import { SettingsFrame, settingsAt, settingsPageOf } from "./shell";

/** The address of Add your own. */
const NEW = "new";

type Asking =
  /** A project's own server, before it's switched on; with `part`, only that one. */
  | { type: "start"; thing: Thing; parts: Part[]; part?: Part }
  /** One that asks something first: a command to agree to, a key, or the user's own app. */
  | { type: "add"; first: AddFirst; thing: Thing; at: Access }
  | { type: "reach"; thing: Thing; at: Access };

/** Settings' Add-ons page; `list` is Settings' own, beside it. */
export const PluginsSettings = ({ route, list }: { route: string; list?: ReactNode }) => <PluginsPage route={route} list={list} {...usePlugins()} />;

/** Add-ons at `route`: the wall of what the user has and can add, one add-on's own page, or Add your own. */
function PluginsPage({ route, list, value, mods: modsPage, onMods, error, onRetry, offline, marks, actions, modActions }: { route: string; list?: ReactNode } & ReturnType<typeof usePlugins>) {
  // What the address asks for; a change made here shows at once, ahead of its address.
  const [at, setAt] = useState({ route, ...pluginsAt(route)! });
  if (at.route !== route) setAt({ route, ...pluginsAt(route)! });
  const { detail, show } = at;
  const browse = toBrowse.use();
  const yours = useYours(value, actions);
  const { shown, busy, failed, setFailed } = yours;
  const [query, setQuery] = useState("");
  const [looked, setLooked] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const later = useRef<HTMLElement>(null);
  const scrolled = useRef(0);
  const go = (change: Partial<At>) => {
    const now = pluginsAt(settingsPageOf(location.hash));
    // An add or a removal that ends once the user has gone elsewhere takes them nowhere.
    if (!now) return;
    setAt((last) => ({ ...last, ...now, ...change }));
    location.hash = settingsAt(pluginsRoute({ ...now, ...change }));
  };
  const open = (key: string | null) => go({ detail: key });
  const home = () => open(null);
  const mods = useMods(modActions, onMods, (id) => open(`mod:${id}`));

  const asked = query.trim();
  const addons: Thing[] = shown?.addons ?? [];
  const mine = addons.filter((each) => !each.removed);
  const entries = shown?.catalog?.entries ?? [];
  const entryOf = (thing: Thing) => thing.entry ?? entries.find((each) => each.id === thing.catalog);
  const fresh = entries.filter((each) => !each.installed && !addons.some((have) => have.catalog === each.id)).map(entryThing);
  const own = readOwn(query);
  const pasted = own && ownThing(own);
  const words = !own && justWords(asked) ? asked : null;
  const lists = useOpenLists(looked === asked ? words : null, actions.browse);
  const wider = lists.found
    .filter((each) => !each.in_library && !entries.some((entry) => entry.id === each.catalog) && (show === "all" || show === each.kind))
    .map(foundThing);
  const every = [...(modsPage?.installed ?? []), ...(modsPage?.catalog ?? []).filter((each) => !modsPage!.installed.some((have) => have.id === each.id))];
  const modsShown = show === "all" || show === "plugin" ? every.filter((each) => matches(query, each.name, each.line, each.about)) : [];
  const panels = {
    ...panelsOf(mine, fresh, shown?.projects ?? [], show, query),
    gone: { can: "You removed", things: asked ? addons.filter((each) => each.removed && fits(each, show, query)) : [] },
  };

  // A route names an add-on by any of its parts too: its server, one of its skills, or its place in the catalog.
  const thing = detail === null ? undefined : [...addons, ...fresh, ...wider].find((each) => each.key === detail || (!each.isNew && (`catalog:${each.catalog}` === detail || each.parts.some((part) => part.key === detail || part.item === detail))));
  const mod = every.find((each) => `mod:${each.id}` === detail);
  const inside = detail === NEW ? "Add your own" : (mod?.name ?? thing?.name);

  // The wall comes back where it was left; a page of its own starts at its top.
  useLayoutEffect(() => {
    if (page.current) page.current.scrollTop = inside ? 0 : scrolled.current;
  }, [inside]);
  const ready = Boolean(shown);
  useEffect(() => {
    if (!ready || !browse) return;
    later.current?.scrollIntoView({ block: "start" });
    toBrowse.set(false);
  }, [ready, browse]);
  // Escape steps back to the wall first, and out of a field before that.
  useEffect(() => {
    if (!inside) return;
    const back = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || blocked()) return;
      event.preventDefault();
      const field = event.target instanceof HTMLElement && event.target.closest<HTMLElement>("input, textarea");
      if (field) field.blur();
      else home();
    };
    addEventListener("keydown", back, true);
    return () => removeEventListener("keydown", back, true);
  }, [inside]);

  const signIn = (part: Part, of: Thing) => (part.sign_in === "brigadier" ? yours.signIn(part.item!, () => open(of.key)) : open(of.key));
  /** Adds it, and shows it where the user is: its own page, or the wall; said in words only where that is out of sight. */
  const add = async (from: string, send: () => Promise<Plugins & { added?: string }>, dialog = false) => {
    setAdding(from);
    setFailed(null);
    try {
      const back = await send();
      const now = back.addons.find((each) => each.key === back.added || each.parts.some((part) => part.item === back.added || part.key === back.added));
      const here = pluginsAt(settingsPageOf(location.hash))?.detail === from;
      await yours.added(back, () => {
        if (own && !here) setQuery("");
        if (here) open(now?.key ?? null);
      });
      const waits = now && needsYou(now);
      if (now && !dialog && here && waits?.sign_in === "brigadier") signIn(waits, now);
      else if (now && !dialog && !here && !inSight(now.key)) showToast(waits ? `${now.name} is yours. It needs a sign-in.` : `${now.name} is yours, and on.`, { tone: "success", actions: waits ? [{ label: "Sign in", run: () => signIn(waits, now) }] : [] });
      return waits ?? null;
    } finally {
      setAdding(null);
    }
  };
  const onAdd = (from: Thing, to: Access = EVERYWHERE) => {
    if (from.entry?.app) return setAsking({ type: "reach", thing: from, at: to });
    const first = from.found?.form && firstOf({ ...from.found, form: from.found.form });
    if (first && first.form.kind === "server" && (!first.form.remote || first.step === "form")) return setAsking({ type: "add", first, thing: from, at: to });
    const draft = first ? draftOf(first.form) : from.own && ownDraft(from.own);
    void add(from.key, () => (draft ? actions.add({ ...draft, ...to, on: true }) : actions.install(from.entry!.id, to.scope, "", to.agents))).catch((cause: unknown) => setFailed(errorText(cause)));
  };
  // Any server a project's own file names waits for the user's yes before it's switched on [D418].
  const onSwitch = (of: Thing, on: boolean) => {
    const repo = partsOf(of).filter((part) => part.repo);
    if (on && repo.length) setAsking({ type: "start", thing: of, parts: repo });
    else yours.set(of, { on });
  };
  const onPart = (of: Thing, part: Part, on: boolean) => (on && part.repo ? setAsking({ type: "start", thing: of, parts: [part], part }) : yours.setPart(of, part.key, on));
  const onRemove = (of: Thing, part?: Part) => {
    // The last one in it takes the add-on with it.
    if (part && partsOf(of).length > 1) return yours.remove(of, part.key);
    yours.remove(of);
    if (thing) home();
    showToast(`Removed ${of.name}`, { actions: [{ label: "Undo", run: () => yours.restore(of) }] });
  };

  const goBeyond = () => {
    if (pasted) onAdd(pasted);
    else if (words) setLooked(asked);
  };
  const hits = [...panels.can, ...panels.cant].flatMap((panel) => panel.things);
  const first = hits.find((each) => each.name.toLowerCase().startsWith(asked.toLowerCase())) ?? hits[0];
  const nothing = modsShown.length + panels.can.length + panels.cant.length + panels.gone.things.length + wider.length === 0;
  const close = () => setAsking(null);
  const places = { agents: shown?.agents ?? [], projects: shown?.projects ?? [], marks };
  const steps = [
    ...(show !== "all" || !inside ? [{ name: NAME[show], onOpen: inside ? home : undefined }] : []),
    ...(inside ? [{ name: inside }] : []),
  ];

  const body = () => {
    if (!shown) return error ? <ErrorLine error={error} className="px-5 py-6 @card-one-row:px-10" actions={<Button variant="soft" size="sm" onClick={onRetry}>Try again</Button>} /> : <Waiting />;
    if (detail === NEW) return <AddPage places={places} pickFolder={actions.pickFolder} onAdd={async (draft, to) => void (await add(NEW, () => actions.add({ ...draft, ...to, on: true })))} onClose={home} />;
    if (mod) return <ModPage key={mod.id} mod={mod} mods={mods} onGone={home} />;
    if (thing)
      return (
        <ItemPage
          key={thing.key}
          thing={thing}
          entry={entryOf(thing)}
          places={places}
          adding={adding === thing.key}
          busy={busy}
          devices={yours.devices}
          acts={{
            show: actions.show,
            reveal: actions.reveal,
            onAdd: (to) => onAdd(thing, to),
            onSwitch: (on) => onSwitch(thing, on),
            onPart: (part, on) => onPart(thing, part, on),
            onRemove: (part) => onRemove(thing, part),
            onRestore: (part) => yours.restore(thing, part?.key),
            onAccess: (change) => yours.set(thing, change),
            onSignIn: (part) => signIn(part, thing),
            onCancel: (part) => yours.cancel(part.item!),
            onRetry: (part) => yours.retry(part.item!),
            onSignOut: (part) => yours.signOut(part.item!),
            onOwnApp: entryOf(thing)?.app && (() => setAsking({ type: "reach", thing: { ...thing, entry: entryOf(thing) }, at: thing })),
          }}
        />
      );
    return (
      <Wall
        show={show}
        onShow={(next) => go({ show: next, detail: null })}
        query={query}
        onQuery={setQuery}
        onEnter={() => (pasted || nothing ? goBeyond() : first ? open(first.key) : modsShown[0] ? open(`mod:${modsShown[0].id}`) : undefined)}
        panels={panels}
        own={modsShown.length > 0 ? (width) => <OwnCards items={modsShown} width={width} mods={mods} onOpen={(id) => open(`mod:${id}`)} /> : null}
        found={{ can: "From the open lists", things: wider }}
        none={asked && nothing && !pasted ? `Nothing here is called “${asked}”. Have a link or an address for it? Paste it above.` : null}
        beyond={asked && (pasted || words) && <Beyond text={asked} own={own} state={pasted ? (adding === pasted.key ? "busy" : "ask") : looked !== asked ? "ask" : lists.loading ? "busy" : wider.length ? "found" : "none"} error={lists.error} onGo={goBeyond} />}
        later={later}
        acts={{ open, toggle: (of) => onSwitch(of, !isOn(of)), remove: onRemove, restore: (of) => yours.restore(of), add: onAdd, signIn: (of) => signIn(needsYou(of)!, of), adding, busy }}
      />
    );
  };

  return (
    <SettingsFrame
      title="Add-ons"
      icon={<Shapes className="text-group-orange" />}
      onTitle={() => go({ show: "all", detail: null })}
      steps={steps}
      list={list}
      end={
        <div className="app-no-drag ms-auto flex shrink-0 items-center gap-1.5">
          <PinButton place={inside && detail !== NEW ? { kind: "settings", route: pluginsRoute({ detail: thing?.key ?? detail }), label: inside } : { kind: "page", page: "extensions" }} />
          {detail !== NEW && (
            <Button size="sm" disabled={!shown || offline} onClick={() => open(NEW)}>
              <Plus aria-hidden />
              <span className="@max-card-narrow:sr-only">Add your own</span>
            </Button>
          )}
        </div>
      }
    >
      <div ref={page} data-rows={inside ? undefined : ""} inert={offline} onScroll={(event) => !inside && (scrolled.current = event.currentTarget.scrollTop)} className={cx("@container isolate flex min-h-0 flex-1 flex-col scroll-gutter overflow-y-auto", offline && "opacity-disabled")}>
        {body()}
        {failed && (
          <div role="alert" className="sticky bottom-3 mx-5 mt-auto flex items-center gap-3 rounded-settings border border-divider bg-card px-4 py-2 @card-one-row:mx-10">
            <ErrorLine error={failed} className="min-w-0 flex-1" />
            <Button variant="ghost" size="xs" onClick={() => setFailed(null)}>
              Close
            </Button>
          </div>
        )}
      </div>
      {asking?.type === "add" && (
        <AddDialog
          first={asking.first}
          scope={asking.at.scope}
          projects={places.projects}
          pickFolder={actions.pickFolder}
          onAdd={(draft) => add(asking.thing.key, () => actions.add({ ...draft, agents: asking.at.agents }), true).then((waits) => (waits?.sign_in === "brigadier" ? waits.item : null))}
          actions={actions}
          onClose={close}
        />
      )}
      {asking?.type === "reach" && (
        <InstallDialog
          name={asking.thing.name}
          mark={<AddonMark thing={asking.thing} />}
          line="Your agents get it in the projects you pick."
          projects={places.projects}
          app={asking.thing.entry!.app}
          scope={asking.at.scope}
          install={(scope, clientId) => add(asking.thing.key, () => actions.install(asking.thing.entry!.id, scope, clientId, asking.at.agents), true).then((waits) => (waits?.sign_in === "brigadier" ? waits.item : null))}
          actions={actions}
          onClose={close}
        />
      )}
      {asking?.type === "start" && (
        <StartDialog
          items={asking.parts.map((part) => ({ name: part.name, detail: part.detail }))}
          onStart={() => {
            if (asking.part) yours.setPart(asking.thing, asking.part.key, true);
            else yours.set(asking.thing, { on: true });
            close();
          }}
          onClose={close}
        />
      )}
    </SettingsFrame>
  );
}

/** The wall before it's read. */
function Waiting() {
  return (
    <div role="status" aria-label="Opening your add-ons" className="flex flex-col gap-2.5 px-5 pt-2 pb-14 @card-one-row:px-10">
      <Skeleton className="h-12 w-full rounded-capsule" />
      <Skeleton className="mt-3 h-44 w-full rounded-overlay" />
      <Skeleton className="h-36 w-full rounded-overlay" />
      <Skeleton className="h-36 w-3/4 rounded-overlay" />
    </div>
  );
}
