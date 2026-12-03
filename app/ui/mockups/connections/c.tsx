// Settings › Connections, the real page on a fake daemon, one state per ?s=<case>; with none, a list of them. Not the
// app: nothing here reaches a daemon. A row opens its phone's page by the hash, as in Settings. In `first` and `add`
// a phone scans the code 3 s in, and Allow pairs it.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { TooltipProvider } from "../../src/components/tooltip";
// Settings' pages first, as the app loads them: their imports go round.
import "../../src/settings/shell";
import { ConnectionsPage, HREF, type Status } from "../../src/settings/connections";
import type { Device } from "../../src/settings/connections-device";
// A QR-like grid of squares.
import QR from "./qr.svg?raw";

const HOUR = 3600_000;
const POWERS = { shell: true, level: false, overnight: true, settings: false, paths: false, site: true };
const phone = (id: string, name: string, seen: number, via: Device["via"], model = "iPhone 17 Pro", learned = true): Device => ({ id, via, name, model, os: "iOS 27.2", paired: Date.now() - 30 * 24 * HOUR, seen, powers: POWERS, learned });
const PERSONAL = phone("p1", "Personal iPhone", Date.now(), "wifi");
const WORK = phone("p2", "Work iPhone", Date.now(), "relay", "iPhone 16");
const TRAVEL = phone("p3", "Travel iPhone", Date.now() - 20 * HOUR, null, "iPhone 13 mini");
const NEW = phone("p7", "Field iPhone", Date.now() - 2 * HOUR, null, "iPhone 15", false);
const THREE = [PERSONAL, WORK, TRAVEL];
const SIX = [...THREE, phone("p4", "Studio iPhone", Date.now(), "tailscale", "iPhone 15 Pro"), phone("p5", "Test iPhone", Date.now(), "direct", "iPhone SE"), phone("p6", "Old iPhone", Date.now() - 4 * 24 * HOUR, null, "iPhone 12")];
const month = new Date().toISOString().slice(0, 7);
const until = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1) / 1000;

type Case = Partial<Omit<Status, "relay">> & { relay?: Partial<Status["relay"]>; used?: number; next?: string; fail?: string[]; log?: boolean; title: string };
const CASES: Record<string, Case> = {
  first: { title: "First iPhone: the code opens by itself, a phone scans 3 s in", devices: [], on: false, port: null, next: "Personal iPhone" },
  "first-closed": { title: "First iPhone, the dialog closed", devices: [], on: true },
  check: { title: "Check six digits", devices: [], pending: { device: "Personal iPhone", check: "482619" } },
  "check-home": { title: "Check six digits, then Allow offers away from home", devices: [PERSONAL], pending: { device: "Work iPhone", check: "042917" } },
  reused: { title: "Used code renewed", devices: [PERSONAL], warning: "reused" },
  one: { title: "One paired iPhone", devices: [PERSONAL] },
  overview: { title: "Three iPhones, relay on", devices: THREE, relay: { on: true }, used: 36e6 },
  add: { title: "Add another iPhone (click Connect iPhone)", devices: THREE, relay: { on: true }, used: 36e6, next: "Field iPhone" },
  many: { title: "Six iPhones, relay and Tailscale", devices: SIX, relay: { on: true }, used: 36e6, tailscale_on: true, tailscale: { installed: true, address: "100.101.7.12" } },
  off: { title: "Phone access off", devices: THREE, on: false, relay: { on: true }, used: 36e6 },
  starting: { title: "Starting", devices: [PERSONAL], port: null },
  "not-learned": { title: "A phone that hasn't learned the way from away", devices: [PERSONAL, NEW], relay: { on: true }, used: 12e6, log: true },
  firewall: { title: "Windows Firewall", devices: [PERSONAL], firewall: false, name: "Studio PC" },
  gateway: { title: "Gateway can't start (macOS)", devices: [PERSONAL], port: null, unable: "brigadier-remote: No such file or directory (os error 2)" },
  "gateway-first": { title: "Gateway can't start, first iPhone: the reason where the code would be", devices: [], on: false, port: null, unable: "brigadier-remote: No such file or directory (os error 2)" },
  discovery: { title: "This Wi-Fi isn't told (Linux)", devices: [PERSONAL], announced: false, name: "Linux desktop" },
  network: { title: "No network", devices: [PERSONAL], addresses: [] },
  "relay-limit": { title: "Relay paused at its monthly limit", devices: [PERSONAL], relay: { on: true, ready: true }, used: 150e6, tailscale: { installed: true, address: null } },
  "relay-near": { title: "Relay near its limit", devices: [PERSONAL], relay: { on: true }, used: 128e6 },
  "relay-down": { title: "Relay unreachable", devices: [PERSONAL], relay: { on: true, ready: false, closed: 0 }, used: 36e6 },
  "relay-refused": { title: "Relay refused", devices: [PERSONAL], relay: { on: true, ready: false, closed: 4403 }, used: 36e6 },
  "tailscale-install": { title: "Tailscale on, not installed", devices: [PERSONAL], tailscale_on: true },
  "tailscale-sign-in": { title: "Tailscale on, not signed in", devices: [PERSONAL], tailscale_on: true, tailscale: { installed: true, address: null } },
  service: { title: "Background service not answering", devices: [PERSONAL], fail: ["status"] },
  failed: { title: "An action failed (switch Notifications)", devices: [PERSONAL], fail: ["push"] },
};

function fake(scene: Case) {
  const relay = { on: false, url: null, ready: true, room: null, seen: 0, closed: null, usage: null, ...scene.relay } as Status["relay"];
  if (scene.used !== undefined) relay.usage = { month, used: scene.used, ceiling: 150e6, until, paused: scene.used >= 150e6 ? "ceiling" : null };
  const status: Status = {
    on: true,
    port: 4789,
    addresses: ["192.168.1.24"],
    name: "Studio Mac",
    offer: null,
    pending: null,
    warning: null,
    awake: true,
    push: { on: true, knows_away: true },
    tailscale: { installed: false, address: null },
    tailscale_on: false,
    firewall: null,
    unable: null,
    announced: true,
    ...scene,
    devices: [...(scene.devices ?? [])],
    relay,
  };
  let next = scene.next;
  let statusReads = 0;
  return async (verb: string, ...args: string[]): Promise<Record<string, any>> => {
    // The service answers the first read, then stops.
    if (scene.fail?.includes(verb) && (verb !== "status" || statusReads++ > 0)) throw new Error(verb === "status" ? "Brigadier's background service didn't answer" : `Couldn't turn ${args[0] ?? ""} notifications.`);
    if (verb === "on") [status.on, status.port] = [true, scene.unable ? null : 4789];
    if (verb === "off") [status.on, status.port] = [false, null];
    if (verb === "offer" && status.port !== null) {
      status.offer = { url: "brigadier://pair", code: "F7K3P9T2AJ6NH4Q8", svg: QR, expires: Date.now() + 5 * 60_000 };
      status.warning = null;
      // A phone scans it a moment later.
      const name = next;
      next = undefined;
      if (name) window.setTimeout(() => ([status.offer, status.pending] = [null, { device: name, check: "482619" }]), 3000);
    }
    if (verb === "allow" && status.pending) {
      status.devices.push(phone(`p${status.devices.length + 10}`, status.pending.device, Date.now(), "wifi", "iPhone 16 Pro"));
      status.pending = null;
    }
    if (verb === "deny") status.pending = null;
    if (verb === "firewall") status.firewall = true;
    if (verb === "relay") status.relay = { ...status.relay, on: args[0] === "on", ready: true, closed: null };
    if (verb === "tailscale") status.tailscale_on = args[0] === "on";
    if (verb === "revoke") status.devices = status.devices.filter((device) => device.id !== args[0]);
    if (verb === "push") status.push.on = args[0] === "on";
    if (verb === "awake") status.awake = args[0] === "on";
    if (verb === "device") status.devices = status.devices.map((d) => (d.id === args[0] && d.powers ? { ...d, powers: { ...d.powers, [args[2]!]: args[3] === "on" } } : d));
    if (verb === "log")
      return {
        entries: scene.log
          ? []
          : [
              { at: Date.now() - 2 * 60_000, power: "shell", argv: ["pnpm", "test"] },
              { at: Date.now() - 9 * 60_000, power: "git", argv: ["git", "push", "origin", "fix/login"] },
              { at: Date.now() - 31 * 60_000, power: "site", argv: ["take-over", "localhost:5173"] },
              { at: Date.now() - 26 * HOUR, power: "paths", argv: ["~/Downloads/spec final.pdf"] },
            ],
      };
    return structuredClone(status);
  };
}

const shown = new URLSearchParams(location.search).get("s") ?? "";
const at = CASES[shown];
const remote = at && fake(at);
const detailOf = () => (location.hash.startsWith(`${HREF}/`) ? decodeURIComponent(location.hash.slice(HREF.length + 1)) : undefined);

function Gallery() {
  const [detail, setDetail] = useState(detailOf);
  useEffect(() => {
    const onHash = () => setDetail(detailOf());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return at ? (
    <div className="flex h-screen flex-col pt-4">
      <ConnectionsPage key={detail ?? ""} detail={detail} remote={remote} />
    </div>
  ) : (
    <ul className="flex flex-col gap-1 p-6 text-sm">
      {Object.entries(CASES).map(([name, scene]) => (
        <li key={name}>
          <a className="text-link" href={`?s=${name}`}>
            {name}
          </a>
          <span className="text-quiet-foreground">{` · ${scene.title}`}</span>
        </li>
      ))}
    </ul>
  );
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Gallery />
  </TooltipProvider>,
);
