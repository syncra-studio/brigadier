import { DurableObject } from "cloudflare:workers";
import type { Purchase } from "./apple";
import { type Env, now } from "./wire";

const COMPUTERS = 3;
// A place whose phone hasn't connected for this long may go to another computer.
const STALE = 7 * 86_400;
// Apple tries a failed renewal for 60 days; the plan's computers are forgotten after that.
const FORGET = 60 * 86_400;

type Held = Omit<Purchase, "plan"> & { rooms: Record<string, number> };
/** What a phone is told: whether its computer has a place, until when the plan is paid (unix s), and the places taken. */
export type Place = { state: "on" | "full" | "ended"; until: number; used: number; of: number };

// One subscription: the last state Apple signed, and its computers' rooms with when each last claimed its place.
export class Plans extends DurableObject<Env> {
  // One change at a time, so a room never hears an older answer after a newer one.
  private turn: Promise<unknown> = Promise.resolve();

  /** Takes in `p`, and gives `room` a place, or with `off` frees it. Every room of the plan is told each time, so one missed before catches up. */
  update(p: Purchase, room?: string, off = false): Promise<Place> {
    const next = this.turn.then(() => this.apply(p, room, off));
    this.turn = next.catch(() => {});
    return next;
  }

  private async apply({ plan, ...p }: Purchase, room?: string, off = false): Promise<Place> {
    const held = await this.ctx.storage.get<Held>("plan");
    // A receipt from before a refund or a renewal can be sent again: only a later word on the same period, or a later period, counts.
    const newer = !held || (held.id === p.id ? p.signed > held.signed : p.expires > held.expires);
    const rooms = { ...held?.rooms };
    const s: Held = { ...(newer ? p : held), rooms };
    const until = s.revoked ? 0 : s.expires;
    const on = until > now();
    const tell = (r: string, t: number) => this.env.ROOM.get(this.env.ROOM.idFromName(r)).plan(plan, t);
    let out = off && room && room in rooms ? room : undefined;
    if (!off && room && on) {
      const [oldest] = Object.keys(rooms).sort((a, b) => rooms[a] - rooms[b]);
      const full = !(room in rooms) && Object.keys(rooms).length >= COMPUTERS;
      if (full && rooms[oldest] < now() - STALE) out = oldest;
      if (!full || out) rooms[room] = now();
    }
    // Told before its place is free, so one that can't be told keeps it.
    if (out) {
      await tell(out, 0);
      delete rooms[out];
    }
    await this.ctx.storage.put("plan", s);
    await this.ctx.storage.setAlarm((s.expires + FORGET) * 1000);
    await Promise.all(Object.keys(rooms).map((r) => tell(r, until)));
    return { state: !on ? "ended" : room && room in rooms ? "on" : "full", until, used: Object.keys(rooms).length, of: COMPUTERS };
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
