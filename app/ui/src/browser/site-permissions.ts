import { type ComponentType, useEffect } from "react";

import { showToast } from "../components/toast";
import { Camera, MapPin, Mic } from "../icons/browser";
import { errorText, run, store } from "../onboarding/api";

/*
 * Each site's remembered camera, microphone and location answers, by profile. Rust keeps them
 * (crates/cli/src/browser/permissions.rs); this shows a change at once and takes Rust's answer.
 */

export type SiteDevice = "camera" | "microphone" | "location";
/** `ask` is no answer: the site asks again. */
export type SiteAnswer = "allow" | "block" | "ask";
export type SiteAnswers = Partial<Record<SiteDevice, SiteAnswer>>;
type AnswerRow = { origin: string; device: SiteDevice; answer: SiteAnswer };
/** What main says to remember of an answer to the page's card. */
export type KeptAnswers = { profile: string; rows: AnswerRow[] };
type Sites = Record<string, SiteAnswers>;

export const SITE_DEVICES: readonly { device: SiteDevice; label: string; Icon: ComponentType<{ className?: string }> }[] = [
  { device: "camera", label: "Camera", Icon: Camera },
  { device: "microphone", label: "Microphone", Icon: Mic },
  { device: "location", label: "Location", Icon: MapPin },
];
export const SITE_ANSWERS: readonly { value: SiteAnswer; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "block", label: "Don't allow" },
  { value: "ask", label: "Ask" },
];

type Known = { sites?: Sites; error?: string };
const profiles = store<Record<string, Known>>({});
const land = (profile: string, known: Known) => profiles.set({ ...profiles.get(), [profile]: known });

/** One call after the other, so no answer lands over a later change's. */
let queue: Promise<unknown> = Promise.resolve();
const latest = new Map<string, number>();

function call(profile: string, args: string[]): Promise<void> {
  const mine = (latest.get(profile) ?? 0) + 1;
  latest.set(profile, mine);
  const done = queue.then(async () => {
    const { sites } = await run(["browser", "-", "permissions", ...args, "--profile", profile]);
    if (latest.get(profile) === mine) land(profile, { sites: sites as Sites });
  });
  queue = done.catch(() => {});
  return done;
}

const load = (profile: string): Promise<void> =>
  call(profile, ["list"]).catch((error: unknown) => land(profile, { ...profiles.get()[profile], error: errorText(error) }));

// A change in one window (Settings or the app) is read again in the others, as their storage event says.
let changes = 0;
const changed = () => localStorage.setItem("sitePermissionsChanged", `${Date.now()}-${++changes}`);
addEventListener("storage", (event) => {
  if (event.key === "sitePermissionsChanged") for (const profile of Object.keys(profiles.get())) void load(profile);
});

/** Shown at once, then Rust's answer; a refusal says why and reads the list again. */
export function setSitePermissions(profile: string, rows: AnswerRow[]): void {
  const sites = { ...profiles.get()[profile]?.sites };
  for (const { origin, device, answer } of rows) {
    const { [device]: _, ...others } = sites[origin] ?? {};
    sites[origin] = answer === "ask" ? others : { ...others, [device]: answer };
    if (Object.keys(sites[origin]).length === 0) delete sites[origin];
  }
  // Not before the first read, which would show these as the whole list.
  if (profiles.get()[profile]?.sites) land(profile, { sites });
  call(profile, ["set", JSON.stringify(rows)]).then(changed, (error: unknown) => {
    showToast(`Couldn't save the site's permissions. ${errorText(error)}`, { tone: "error" });
    void load(profile);
  });
}

/** Clear browsing data's part. */
export const clearSitePermissions = (profile: string): Promise<void> => call(profile, ["clear"]).then(changed);

/** After an import put answers in Rust's list: shown here and in the other windows. */
export const sitePermissionsImported = (profile: string): Promise<void> => load(profile).then(changed);

/** The profile's sites with their answers, read again each time a list of them opens. */
export function useSitePermissions(profile: string): Known & { retry: () => void } {
  useEffect(() => void load(profile), [profile]);
  return { ...profiles.use()[profile], retry: () => void load(profile) };
}
