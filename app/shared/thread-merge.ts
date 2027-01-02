import type { Item, Session, Turn, Work } from "./thread";

/** Each held list's rows by id, kept across pushes so a streamed token costs a lookup, not a rebuild. */
const places = new WeakMap<readonly Item[], Map<string, number>>();

/**
 * A thread push put into the rows held, for both apps' stores. A row older than the pages held, or newer than an island's,
 * comes with its page, and an older turn with it; under an island a new turn does too, unless its last block goes on in it, so the turns stay in order.
 * Null when a row's new words alone (`textFrom`, a drawing's page `pageFrom`) don't go on from those held: the caller asks for a fresh thread.
 */
export function applyThreadFrame(session: Session, frame: Record<string, any>): Session | null {
  const { before = null, after = null } = session;
  const at = places.get(session.items) ?? new Map(session.items.map((item, i) => [item.id, i]));
  // Its map is about to change: only the rows it ends up naming keep it.
  places.delete(session.items);
  const items = frame.items.length ? session.items.slice() : session.items;
  for (const { textFrom, pageFrom, ...item } of frame.items as (Item & { textFrom?: number; pageFrom?: number })[]) {
    const i = at.get(item.id);
    if (i === undefined && before !== null && item.n !== undefined && item.n < before) continue;
    if (i === undefined && after !== null && item.n !== undefined && item.n >= after) continue;
    const held = textFrom === undefined ? "" : (items[i ?? -1] as { text?: string | null } | undefined)?.text;
    if (textFrom !== undefined && held?.length !== textFrom) return null;
    if (held && "text" in item) item.text = held + item.text;
    if (pageFrom !== undefined && item.kind === "drawing") {
      const drawn = (items[i ?? -1] as { page?: string } | undefined)?.page;
      if (drawn?.length !== pageFrom) return null;
      item.page = drawn + item.page;
    }
    if (i === undefined) at.set(item.id, items.push(item) - 1);
    else items[i] = item;
  }
  places.set(items, at);
  let turns = session.turns;
  for (const turn of frame.turns as Turn[]) {
    const i = turns.findIndex((each) => each.id === turn.id);
    if (i < 0 && ((after !== null && !(turn.block && turn.block === (turns.at(-1)?.block ?? turns.at(-1)?.id))) || (before !== null && turn.startedAt < (turns[0]?.startedAt ?? 0)))) continue;
    turns = i < 0 ? [...turns, turn] : turns.map((each, j) => (j === i ? turn : each));
  }
  let subagents = session.subagents;
  if (subagents && (frame.items as Item[]).some((item) => item.kind === "childAgent")) {
    subagents = subagents.slice();
    for (const item of frame.items as Item[]) {
      if (item.kind !== "childAgent") continue;
      const i = subagents.findLastIndex((each) => each.id === item.id);
      if (i < 0) subagents.push(item);
      else subagents[i] = item;
    }
  }
  const work = after === null ? (frame.work as Work[]) : (frame.work as Work[]).filter((each) => turns.some((turn) => turn.id === each.turnId));
  return {
    ...session,
    items,
    subagents,
    turns,
    // A block carried on comes again by its turn id: its new work replaces its old.
    work: work.length ? [...(session.work ?? []).filter((each) => !work.some((w) => w.turnId === each.turnId)), ...work] : session.work,
    setup: "setup" in frame ? frame.setup : session.setup,
    approvals: frame.approvals ?? session.approvals,
    questions: frame.questions ?? session.questions,
    rewind: frame.rewind ?? session.rewind,
    // Whole, when Rust's files for them changed; a board is null once it's gone.
    board: "board" in frame ? frame.board : session.board,
    tabs: frame.tabs ?? session.tabs,
    places: frame.places ?? session.places,
  };
}

/**
 * A page or an island put with the rows held: where they touch, one run of rows by
 * `n`, the page's copies winning (it was read after them); where they don't (`touch` false), the island alone, and
 * the rows newer than it come as the view gets there.
 */
export function mergePage(session: Session, frame: Record<string, any>): { session: Session; touch: boolean } {
  let { before = null, after = null } = session;
  const got = frame.items as Item[];
  const [first, end] = [session.items[0]?.n ?? Infinity, after ?? Infinity];
  const [from, to] = [got[0]?.n ?? Infinity, (frame.after as number | null) ?? Infinity];
  const touch = from <= end && to >= first;
  const above = from < first;
  const byId = new Map(touch ? session.items.map((item) => [item.id, item]) : []);
  for (const item of got) byId.set(item.id, item);
  const items = touch && got.length === 0 ? session.items : [...byId.values()].sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  if (!touch || above) before = frame.before;
  if (!touch) after = frame.after;
  else if (frame.after === null || after === null) after = null;
  else after = Math.max(after, frame.after);
  const join = <T>(have: readonly T[], come: readonly T[], key: (each: T) => string): T[] => {
    if (!touch) return [...come];
    const fresh = new Map(come.map((each) => [key(each), each]));
    const kept = new Set(have.map(key));
    const extra = come.filter((each) => !kept.has(key(each)));
    const now = have.map((each) => fresh.get(key(each)) ?? each);
    return above ? [...extra, ...now] : [...now, ...extra];
  };
  const turns = join(session.turns, frame.turns as Turn[], (turn) => turn.id);
  return { session: { ...session, before, after, items, turns, work: join(session.work ?? [], frame.work as Work[], (each) => each.turnId) }, touch };
}
