import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { CARD_SURFACE, RowText, SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { Plus, Spinner } from "../icons";
import { DeviceCode } from "../onboarding/agents";
import { errorText } from "../onboarding/api";
import { type AddFirst, AddDialog, type Draft, draftOf, InstallDialog, StartDialog } from "./plugins-dialogs";
import { type Item, type Kind, matches, type Plugins, usePlugins } from "./plugins";
import { firstOf, Loading, useOpenLists } from "./plugins-browse";
import { inSight } from "./plugins-glide";
import { ModRows } from "./plugins-integrations";
import { type At, pluginsAt, pluginsRoute, type Show, toBrowse } from "./plugins-nav";
import { AddOwn, ownDraft } from "./plugins-own";
import { Mark, type Place, Row } from "./plugins-row";
import { SearchBar } from "./plugins-search";
import { entryThing, fits, foundThing, holds, justWords, KIND, needsYou, type Own, ownThing, readOwn, scopeWords, type Thing, thingsOf } from "./plugins-things";
import { Tray } from "./plugins-tray";
import { ViewDialog } from "./plugins-view";
import { useYours } from "./plugins-yours";
import { settingsAt, settingsPageOf } from "./shell";
import { PLUGINS_LINE, removeLine } from "../../../shared/plugins";

const GRID = "grid grid-flow-row-dense grid-cols-1 gap-x-2";
const TWO = "@reading:grid-cols-2";
/** How many of each shelf show before "Show all". */
const MOST = 5;

type Asking =
  | { type: "own" }
  | { type: "remove"; thing: Thing }
  | { type: "start"; thing: Thing }
  /** One that asks something first: a command to agree to, a key, or the user's own app. */
  | { type: "add"; first: AddFirst; thing: Thing }
  | { type: "reach"; thing: Thing }
  | { type: "read"; key: string; title: string; kind: Kind; at?: string };

/** Settings' Plugins page. */
export const PluginsSettings = ({ route }: { route: string }) => <PluginsPage route={route} {...usePlugins()} />;

/** Plugins at `route`, one page: what the user has, and what they can add, under one search and one filter. */
function PluginsPage({ route, value, mods, onMods, error, offline, marks, actions, modActions }: { route: string } & ReturnType<typeof usePlugins>) {
  // What the address asks for; a change made here shows at once, ahead of its address.
  const [at, setAt] = useState({ route, ...pluginsAt(route)! });
  if (at.route !== route) setAt({ route, ...pluginsAt(route)! });
  const { detail, show } = at;
  const browse = toBrowse.use();
  const yours = useYours(value, actions);
  const { shown, busy, failed, setFailed } = yours;
  const [query, setQuery] = useState("");
  const [whole, setWhole] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const shelf = useRef<HTMLElement>(null);
  const go = (change: Partial<At>) => {
    const now = pluginsAt(settingsPageOf(location.hash));
    // An add or a removal that ends once the user has gone elsewhere takes them nowhere.
    if (!now) return;
    setAt((last) => ({ ...last, ...now, ...change }));
    location.hash = settingsAt(pluginsRoute({ ...now, ...change }));
  };

  const asked = query.trim();
  const labels = Object.keys(marks);
  const mine = shown ? thingsOf(shown) : [];
  const entries = shown?.catalog?.entries ?? [];
  const held = new Set([...mine.map((each) => each.id), ...mine.map((each) => each.entry?.id)]);
  const fresh = entries.filter((each) => !each.installed && !held.has(each.id)).map((each) => entryThing(each, labels));
  const own = readOwn(query);
  const pasted = own && ownThing(own, labels);
  const lists = useOpenLists(asked && !own && justWords(asked) ? asked : null, actions.browse);
  const wider = lists.found
    .filter((each) => !each.in_library && !entries.some((entry) => entry.id === each.catalog) && (show === "all" || show === each.kind))
    .map((each) => foundThing(each, labels))
    .filter((each) => !held.has(each.id));
  const every = [...(mods?.installed ?? []), ...(mods?.catalog ?? []).filter((each) => !mods!.installed.some((have) => have.id === each.id))];

  // A route names a thing by any of its parts: its server, one of its skills, or its place in Browse.
  const opened = [...mine, ...fresh, ...wider, ...(pasted ? [pasted] : [])].find((each) => each.id === detail || each.items.some((item) => item.key === detail) || (each.entry && `catalog:${each.entry.id}` === detail));
  const open = opened?.id ?? detail;
  const own_ = useRef<string | null>(null);
  const setOpen = (id: string | null) => ((own_.current = id), go({ detail: id }));
  const toggle = (id: string) => setOpen(open === id ? null : id);

  // Opened from elsewhere (⌘K, a pin, the composer): the row, or Browse, comes into view.
  const ready = Boolean(shown && (mods || !detail?.startsWith("mod:")));
  useEffect(() => {
    if (!ready) return;
    if (browse) shelf.current?.scrollIntoView({ block: "start" });
    else if (detail && detail !== own_.current) page.current?.querySelector(`[data-row="${CSS.escape(open!)}"]`)?.scrollIntoView({ block: "start" });
    if (detail !== own_.current) setQuery("");
    own_.current = detail;
    if (browse) toBrowse.set(false);
  }, [ready, detail, browse]);

  const signIn = (item: Item, thing: Thing) => (item.sign_in === "brigadier" ? yours.signIn(item, () => setOpen(thing.id)) : setOpen(thing.id));
  /** Adds it, on everywhere, and shows it going up to yours; said in words only where that is out of sight. */
  const add = async (thing: Thing, send: () => Promise<Plugins & { added?: string }>) => {
    setAdding(thing.id);
    setFailed(null);
    try {
      const back = await send();
      await yours.added(back, () => {
        setOpen(null);
        if (own) setQuery("");
      });
      const now = thingsOf(back).find((each) => each.items.some((item) => item.key === back.added));
      const waits = now && needsYou(now);
      if (now && !inSight(now.id)) showToast(waits ? `${now.name} is yours. It needs a sign-in.` : `${now.name} is yours, and on.`, { tone: "success", actions: waits ? [{ label: "Sign in", run: () => signIn(waits, now) }] : [] });
      return waits ?? null;
    } finally {
      setAdding(null);
    }
  };
  const onEverywhere = (draft: Draft) => actions.add({ ...draft, on: true, scope: { all: true } });
  const addOwn = async (from: Own, draft: Draft) => void (await add(ownThing(from, labels), () => onEverywhere(draft)));
  const onAdd = (thing: Thing) => {
    if (thing.entry?.app) return setAsking({ type: "reach", thing });
    if (thing.found?.form) {
      const first = firstOf({ ...thing.found, form: thing.found.form });
      const { form } = first;
      if (form.kind === "server" && (!form.remote || first.step === "form")) return setAsking({ type: "add", first, thing });
      return void add(thing, () => onEverywhere(draftOf(form))).catch((cause: unknown) => setFailed(errorText(cause)));
    }
    void add(thing, () => (thing.entry ? actions.install(thing.entry.id, { all: true }) : onEverywhere(ownDraft(own!)))).catch((cause: unknown) => setFailed(errorText(cause)));
  };
  // Any server a project's own file names waits for the user's yes before it's switched on [D418].
  const onSwitch = (thing: Thing, on: boolean) => (on && thing.items.some((each) => each.repo) ? setAsking({ type: "start", thing }) : yours.set(thing, { on }));
  const onRead = (thing: Thing) => (key: string, kind: Kind, at?: string) => setAsking({ type: "read", key, kind, at, title: thing.name });

  const mineRow = (thing: Thing, at: number): ReactNode[] => {
    const waits = needsYou(thing);
    const going = thing.servers.find(({ item }) => item && busy[item.key])?.item;
    const word = going && busy[going.key];
    const device = going && yours.devices[going.key];
    const signing = word === "Finish in your browser";
    const theirs = thing.servers.some(({ item }) => item?.sign_in === "cli");
    return [
      <Row
        key={thing.id}
        thing={thing}
        query={query}
        open={open === thing.id}
        onOpen={() => toggle(thing.id)}
        count={thing.kind === "plugin" && Boolean(holds(thing))}
        warn={word ? <span className="text-foreground">{word}</span> : waits?.status === "needs_sign_in" ? <span className="text-warning">Needs sign-in</span> : waits ? <span className="text-destructive">Can't reach it</span> : null}
        action={
          word ? (
            <span className="flex items-center gap-2">
              <Spinner aria-label={word} className="size-icon-md animate-spin text-quiet-foreground motion-reduce:animate-none" />
              {signing && (
                <Button variant="ghost" size="sm" onClick={() => yours.cancel(going.key)}>
                  Cancel
                </Button>
              )}
            </span>
          ) : waits?.status === "needs_sign_in" ? (
            <Button size="sm" onClick={() => signIn(waits, thing)}>
              Sign in
            </Button>
          ) : waits ? (
            <Button variant="outline" size="sm" onClick={() => yours.retry(waits)}>
              Try again
            </Button>
          ) : null
        }
        end={
          <span className="flex shrink-0 items-center gap-3">
            {!word && !waits && <span className={cx("hidden max-w-32 truncate text-xs text-faint-foreground @card-one-row:block", !thing.on && "opacity-disabled")}>{thing.on ? scopeWords(thing.scope, shown!.projects) : "Off"}</span>}
            <Switch aria-label={thing.kind === "plugin" ? `${thing.name} and everything in it` : thing.name} checked={thing.on} onCheckedChange={(on) => onSwitch(thing, on)} />
          </span>
        }
      />,
      open === thing.id && (
        <Tray
          key={`${thing.id} open`}
          thing={thing}
          query={query}
          notch={cx("start-6.5", at % 2 === 1 && "@reading:notch-yours-2")}
          projects={shown!.projects}
          marks={marks}
          acts={{
            onScope: (to) => yours.rescope(thing, to),
            // What an agent's own settings name is switched off here, and removed there [D721].
            onRemove: thing.plugin || thing.items.some((each) => each.kind === "server" && each.from) ? undefined : () => setAsking({ type: "remove", thing }),
            onSignOut: yours.signOut,
            onRead: onRead(thing),
          }}
        >
          {device && <DeviceCode page={device.page} code={device.code} />}
          {theirs && (
            <SettingsCard>
              <div className="flex flex-col gap-2 px-4 py-3">
                <RowText title={thing.name} line="This server signs in only each agent itself." />
                {thing.entry?.app && (
                  <button type="button" className="self-start text-label text-link" onClick={() => setAsking({ type: "reach", thing })}>
                    Use my own {thing.name} app
                  </button>
                )}
              </div>
            </SettingsCard>
          )}
        </Tray>
      ),
    ];
  };
  const newRow = (thing: Thing, at: number, place?: Place): ReactNode[] => [
    <Row
      key={thing.id}
      thing={thing}
      query={query}
      open={open === thing.id}
      onOpen={() => toggle(thing.id)}
      place={place}
      end={
        (!thing.found || thing.found.form) && (
          <Button variant="soft" size="sm" aria-label={`Add ${thing.name}`} disabled={adding === thing.id} onClick={() => onAdd(thing)}>
            {adding === thing.id && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
            Add
          </Button>
        )
      }
    />,
    open === thing.id && (
      <Tray
        key={`${thing.id} open`}
        thing={thing}
        query={query}
        place={place}
        inset
        notch={cx("start-3.5", place ? [null, "@reading:notch-2of3", "@reading:notch-3of3"][at] : at % 2 === 1 && "@reading:notch-2of2")}
        projects={shown!.projects}
        marks={marks}
        acts={{ onRead: onRead(thing) }}
      />
    ),
  ];

  const mineShown = mine.filter((each) => fits(each, show, query));
  const needs = mineShown.filter((each) => needsYou(each) || each.servers.some(({ item }) => item && busy[item.key]));
  const rest = mineShown.filter((each) => !needs.includes(each));
  const newShown = fresh.filter((each) => fits(each, show, query));
  const modsShown = show === "all" ? every.filter((each) => matches(query, each.name, each.line, each.about)) : [];
  const waiting = mine.filter(needsYou).length;
  const off = mine.filter((each) => !each.on).length;
  const inside = mine.filter((each) => each.kind === "plugin").reduce((sum, each) => sum + (show === "skill" ? each.skills : each.servers).length, 0);
  const shelves = [...new Set(entries.map((each) => each.shelf))].map((title) => ({ title, things: newShown.filter((each) => each.entry?.shelf === title) })).filter((each) => each.things.length > 0);
  const all = whole || shelves.some((each) => each.things.findIndex((thing) => thing.id === open) >= MOST);
  const none = mineShown.length + modsShown.length === 0;
  const close = () => setAsking(null);

  return (
    <div ref={page} data-rows inert={offline} className={cx("@container isolate flex min-h-0 flex-1 flex-col scroll-gutter overflow-y-auto pb-8", offline && "opacity-disabled")}>
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 plugins-inset pt-7">
        <div className="flex flex-col gap-1">
          <h1 className="text-page-title font-medium">Plugins</h1>
          <p className="text-sm text-quiet-foreground">{PLUGINS_LINE}</p>
        </div>
        <Button variant="outline" size="sm" disabled={!shown} onClick={() => setAsking({ type: "own" })}>
          <Plus aria-hidden />
          Add your own
        </Button>
      </header>
      <SearchBar
        page={page}
        query={query}
        onQuery={(next) => (setQuery(next), setOpen(null))}
        show={show}
        onShow={(next: Show) => ((own_.current = null), go({ show: next, detail: null }))}
        onEnter={() => setOpen((mineShown[0] ?? pasted ?? newShown[0] ?? wider[0])?.id ?? (modsShown[0] ? `mod:${modsShown[0].id}` : null))}
      />
      <div className="flex flex-col gap-9 plugins-inset pt-3">
        {!shown ? (
          error ? (
            <ErrorLine error={error} className="py-6" />
          ) : (
            <Loading rows={8} label="Opening your plugins" />
          )
        ) : (
          <>
            {!(asked && none) && (
              <section aria-label="Yours" className="flex flex-col gap-3">
                <div className="flex items-baseline gap-2.5">
                  <h2 className="text-nav-title font-semibold">Yours</h2>
                  {!asked && show === "all" && mine.length > 0 && (
                    <span className="text-label text-faint-foreground">
                      {off ? `${mine.length - off} on, ${off} off` : "All on"}
                      {waiting > 0 && (
                        <>
                          , <span className="text-warning">{`${waiting} ${waiting === 1 ? "needs" : "need"} you`}</span>
                        </>
                      )}
                    </span>
                  )}
                </div>
                <div className={CARD_SURFACE}>
                  {needs.length > 0 && <div className={cx(GRID, needs.length > 1 && TWO, "p-2", rest.length > 0 && "border-b border-divider")}>{needs.map(mineRow)}</div>}
                  {rest.length > 0 && <div className={cx(GRID, rest.length > 1 && TWO, "p-2")}>{rest.map(mineRow)}</div>}
                  {!asked && mineShown.length === 0 && <p className="px-5 py-6 text-label text-quiet-foreground">You have no {show === "all" || show === "plugin" ? "plugins" : `${KIND[show].toLowerCase()}s on their own`} yet. Add one below.</p>}
                  {(show === "skill" || show === "server") && !asked && inside > 0 && (
                    <button type="button" onClick={() => go({ show: "plugin", detail: null })} className="w-full cursor-pointer border-t border-divider px-5 py-3 text-start text-xs text-quiet-foreground hover:text-foreground focus-visible:focus-ring">
                      {inside} more {inside === 1 ? "is" : "are"} inside your plugins. <span className="text-foreground">Show plugins</span>
                    </button>
                  )}
                  {modsShown.length > 0 && (
                    <div className={cx("p-2", (mineShown.length > 0 || !asked) && "border-t border-divider")}>
                      <h3 className="px-3 pt-1.5 pb-1 text-xs text-faint-foreground">Comes with Brigadier</h3>
                      <ModRows mods={modsShown} open={open} actions={modActions} onOpen={toggle} onChange={onMods} />
                    </div>
                  )}
                </div>
              </section>
            )}

            <section ref={shelf} aria-label="Browse" className="flex scroll-mt-24 flex-col gap-3">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-nav-title font-semibold">{pasted ? "What you pasted" : "Browse"}</h2>
                {!asked && <span className="text-label text-faint-foreground">New ones to add</span>}
              </div>
              {pasted ? (
                <div className="-mx-3 grid grid-cols-1">{newRow(pasted, 0)}</div>
              ) : asked ? (
                <div className="-mx-3 flex flex-col gap-4">
                  {newShown.length > 0 && <div className={cx(GRID, newShown.length > 1 && TWO)}>{newShown.map((each, at) => newRow(each, at))}</div>}
                  {(wider.length > 0 || lists.loading) && (
                    <div className="flex flex-col gap-1">
                      <h3 className="px-3 text-xs text-faint-foreground">From the open lists. Brigadier doesn't check these, so add only what you trust.</h3>
                      {wider.length > 0 ? <div className={cx(GRID, wider.length > 1 && TWO)}>{wider.map((each, at) => newRow(each, at))}</div> : <Loading rows={4} />}
                    </div>
                  )}
                  <ErrorLine error={lists.error} className="px-3" />
                  {newShown.length + wider.length === 0 && !lists.loading && (
                    <p className="px-3 text-label text-quiet-foreground">
                      {none ? `Nothing is called “${asked}”.` : `Nothing new for “${asked}”.`} Have a link or an address for it? Paste it above.
                    </p>
                  )}
                </div>
              ) : (
                <>
                  <div className="-mx-3 grid grid-cols-1 @reading:grid-cols-3">
                    {show !== "all"
                      ? newShown.map((each, at) => newRow(each, at % 3, { column: (at % 3) + 1, line: Math.floor(at / 3) * 2 + 1 }))
                      : shelves.map((each, at) => [
                          <h3 key={each.title} data-column={at + 1} data-line={1} className="px-3 pt-3 pb-1 text-label text-quiet-foreground @reading:shelf-cell @reading:pt-0">
                            For {each.title}
                          </h3>,
                          (all ? each.things : each.things.slice(0, MOST)).map((thing, row) => newRow(thing, at, { column: at + 1, line: row * 2 + 2 })),
                        ])}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-faint-foreground">Search finds thousands more, from the MCP Registry and skills.sh.</p>
                    {show === "all" && shelves.some((each) => each.things.length > MOST) && (
                      <Button variant="soft" size="sm" onClick={() => (all && open && fresh.some((each) => each.id === open) && setOpen(null), setWhole(!all))}>
                        {all ? "Show fewer" : `Show all ${newShown.length}`}
                      </Button>
                    )}
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </div>
      {failed && (
        <div role="alert" className="sticky bottom-0 mx-4 mt-4 flex items-center gap-3 rounded-settings border border-divider bg-card px-4 py-2 @reading:mx-11">
          <ErrorLine error={failed} className="min-w-0 flex-1" />
          <Button variant="ghost" size="xs" onClick={() => setFailed(null)}>
            Close
          </Button>
        </div>
      )}

      {asking?.type === "own" && <AddOwn pickFolder={actions.pickFolder} onAdd={(from, draft) => addOwn(from, draft).then(close)} onClose={close} />}
      {asking?.type === "add" && shown && (
        <AddDialog
          first={asking.first}
          projects={shown.projects}
          pickFolder={actions.pickFolder}
          onAdd={(draft) => add(asking.thing, () => actions.add(draft)).then((waits) => (waits?.sign_in === "brigadier" ? waits.key : null))}
          actions={actions}
          onClose={close}
        />
      )}
      {asking?.type === "reach" && shown && (
        <InstallDialog
          name={asking.thing.name}
          mark={<Mark thing={asking.thing} />}
          line="Every agent gets it, in the projects you pick."
          projects={shown.projects}
          app={asking.thing.entry!.app}
          install={(scope, clientId) => add(asking.thing, () => actions.install(asking.thing.entry!.id, scope, clientId)).then((waits) => (waits?.sign_in === "brigadier" ? waits.key : null))}
          actions={actions}
          onClose={close}
        />
      )}
      {asking?.type === "read" && <ViewDialog title={asking.title} kind={asking.kind} at={asking.at} read={() => actions.show(asking.key)} reveal={(name) => actions.reveal(`skill:${name}`)} onClose={close} />}
      {asking?.type === "start" && <StartDialog items={asking.thing.items.filter((each) => each.repo)} onStart={() => (yours.set(asking.thing, { on: true }), close())} onClose={close} />}
      <ConfirmDialog
        open={asking?.type === "remove"}
        onOpenChange={(next) => !next && close()}
        title={asking?.type === "remove" ? `Remove ${asking.thing.name}?` : null}
        description={asking?.type === "remove" && (asking.thing.items.length > 1 ? `What is inside goes with it: ${holds(asking.thing)}. Chats already running keep them until they end.` : removeLine(asking.thing.items[0]!))}
        confirm="Remove"
        destructive
        onConfirm={() => {
          if (asking?.type !== "remove") return;
          close();
          setOpen(null);
          yours.remove(asking.thing);
        }}
      />
    </div>
  );
}
