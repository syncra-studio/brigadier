// Brigadier Unlimited: Apple sells it, and each paired computer's relay lifts its limit on Apple's signed receipt, which
// this phone only carries. It goes straight to the relay: a paused phone can't reach its computer.
import Link, { type Pass } from "../modules/link";
import Purchase, { type Receipt } from "../modules/purchase";
import { store } from "../../app/shared/store";

/** A computer's place in the plan, as the relay answers (relay/src/plans.ts). "off": it has no relay to lift. "failed": no answer. */
export type Place = { state: "on" | "full" | "ended"; until: number; used: number; of: number } | "off" | "failed";
export const isOn = (place?: Place) => typeof place === "object" && place.state === "on";

/** `receipt`: the running subscription, null without one, undefined until read. `places` by computer; they mean something only with a receipt. */
export const plan = store<{ receipt?: Receipt | null; places: Record<string, Place> }>({ places: {} });

const day = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });
export const paidLine = (receipt: Receipt) => `Paid until ${day.format(receipt.until * 1000)}`;

async function tell(pass: Pass, jws: string, off = ""): Promise<Place> {
  const r = await fetch(`${pass.url.replace(/\/+$/, "").replace(/^ws/, "http")}/v1/plan?key=${pass.key}&until=${pass.until}&sig=${pass.sig}${off}`, { method: "POST", body: jws });
  if (!r.ok) throw new Error(`the relay answered ${r.status}`);
  return r.json();
}

const passOf = async (pk: string) => (await Link.macs()).find((mac) => mac.pk === pk)?.relay;

/** Reads the subscription again and, with one, claims a place for computer `pk`. */
export async function claim(pk: string) {
  try {
    const receipt = await Purchase.receipt();
    if (!receipt) return plan.set({ ...plan.get(), receipt });
    const pass = await passOf(pk);
    const place = pass ? await tell(pass, receipt.jws).catch((e) => (console.warn("unlimited:", e), "failed" as const)) : "off";
    plan.set({ receipt, places: { ...plan.get().places, [pk]: place } });
  } catch (e) {
    console.warn("unlimited:", e);
  }
}

/** Reads the subscription again, and claims a place for every paired computer. */
export async function refresh() {
  plan.set({ ...plan.get(), receipt: await Purchase.receipt() });
  if (plan.get().receipt) await Promise.all((await Link.macs()).map((mac) => claim(mac.pk)));
}
Purchase.addListener("changed", () => void refresh().catch((e) => console.warn("unlimited:", e)));

/** Frees the place of computer `pk`, which this phone is forgetting. Missed (offline), the relay lets it go after a week. */
export async function release(pk: string) {
  try {
    const [pass, receipt] = await Promise.all([passOf(pk), Purchase.receipt()]);
    if (pass && receipt) await tell(pass, receipt.jws, "&off");
  } catch (e) {
    console.warn("unlimited:", e);
  }
}
