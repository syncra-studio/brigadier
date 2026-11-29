// Mockup only: a fake daemon for the real Settings › Connections page (?v=real), answering `remote …` from memory.
// A QR asked for is scanned 4 s later by "iPhone 16", whose check then waits for Allow. Not the app.
import { connected } from "../src/daemon";

const now = Date.now();
const month = new Date(now).toISOString().slice(0, 7);

// Drawn in the system's own page colours: a raw colour isn't allowed outside the theme.
const SVG = (() => {
  const n = 25;
  let seed = 7;
  const cells: string[] = [];
  const finder = (x: number, y: number) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([fx, fy]) => x >= fx! && x < fx! + 7 && y >= fy! && y < fy! + 7);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      if (!finder(x, y) && (seed >> 8) % 100 < 47) cells.push(`M${x} ${y}h1v1h-1z`);
    }
  const eye = (x: number, y: number) => `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
  const d = `${cells.join("")}${eye(0, 0)}${eye(n - 7, 0)}${eye(0, n - 7)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 29 29"><rect x="-2" y="-2" width="29" height="29" fill="Canvas"/><path fill-rule="evenodd" fill="CanvasText" d="${d}"/></svg>`;
})();

const POWERS = { shell: false, level: false, overnight: false, settings: false, paths: false };

const PAIRED = [
  { id: "p1", name: "iPhone 17 Pro", model: "iPhone", os: "iOS 26", paired: now - 30 * 86_400_000, seen: now, powers: { ...POWERS }, learned: true },
  { id: "p2", name: "iPad Air", model: "iPad", os: "iPadOS 26", paired: now - 60 * 86_400_000, seen: now - 26 * 3_600_000, powers: { ...POWERS, shell: true }, learned: true },
];

export function fakeDaemon(first: boolean) {
  const state = {
    on: !first,
    port: 7420,
    addresses: ["192.168.1.20"],
    name: "Mac",
    offer: null as null | { url: string; code: string; svg: string; expires: number },
    pending: null as null | { device: string; check: string },
    warning: null,
    devices: first ? [] : PAIRED.map((device) => ({ ...device, powers: { ...device.powers } })),
    awake: false,
    relay: { mode: "hosted", url: null, ready: true, room: "r1", seen: now, closed: null, usage: { month, used: 1.2e9, ceiling: 10e9, until: 0, paused: null } },
    push: { on: true, knows_away: true },
    tailscale: { installed: true, address: "100.64.0.7" },
    firewall: null,
    unable: null,
    announced: true,
  };
  let scan: ReturnType<typeof setTimeout> | undefined;
  const { port1, port2 } = new MessageChannel();
  const say = (frame: object) => {
    const json = new TextEncoder().encode(JSON.stringify(frame));
    const out = new Uint8Array(4 + json.length);
    new DataView(out.buffer).setUint32(0, json.length);
    out.set(json, 4);
    port2.postMessage(out);
  };
  const remote = ([verb, a, b, c, d]: string[]): object | null => {
    if (verb === "status") {
      // Its phones but the iPad are open now.
      for (const device of state.devices) if (device.id !== "p2") device.seen = Date.now();
      return state;
    }
    if (verb === "on" || verb === "off") state.on = verb === "on";
    else if (verb === "offer") {
      state.offer = { url: "brigadier://pair", code: "K7QX2MPDR4TW9HBN", svg: SVG, expires: Date.now() + 300_000 };
      clearTimeout(scan);
      scan = setTimeout(() => ((state.offer = null), (state.pending = { device: "iPhone 16", check: "482913" })), 4000);
    } else if (verb === "allow" && state.pending) {
      state.devices.push({ id: `p${Date.now()}`, name: state.pending.device, model: "iPhone", os: "iOS 26", paired: Date.now(), seen: Date.now(), powers: { ...POWERS }, learned: true });
      state.pending = null;
    } else if (verb === "deny") state.pending = null;
    else if (verb === "revoke") state.devices = state.devices.filter((device) => device.id !== a);
    else if (verb === "relay") state.relay.mode = a!;
    else if (verb === "push") state.push.on = a === "on";
    else if (verb === "awake") state.awake = a === "on";
    else if (verb === "log") return { entries: [] };
    else if (verb === "device" && b === "power") {
      const device = state.devices.find((each) => each.id === a);
      if (device) device.powers[c as keyof typeof POWERS] = d === "on";
    } else return null;
    return {};
  };
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
    const { id, op, args = [] } = JSON.parse(new TextDecoder().decode(data.subarray(4)));
    if (op !== "run") return;
    const reply = args[0] === "remote" ? remote(args.slice(1)) : null;
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, message: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
  return connected();
}
