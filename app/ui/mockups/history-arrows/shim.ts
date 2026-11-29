// Mockup only, loaded first: a stand-in for Electron's preload on real.html. A page can't hear the fingers lift, so a
// trackpad scroll's end is told after it rests this long, as main would at the lift; the rest of the bridge does nothing.
const REST_MS = 1500;
const heard = new Set<(news: "mouse" | "lift" | "end") => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
addEventListener(
  "wheel",
  () => {
    clearTimeout(timer);
    timer = setTimeout(() => heard.forEach((listener) => listener("end")), REST_MS);
  },
  { passive: true },
);
const bridge = {
  platform: "darwin",
  onScroll: (listener: (news: "mouse" | "lift" | "end") => void) => (heard.add(listener), () => void heard.delete(listener)),
};
// Anything else answers nothing, ever: callable as an unsubscribe, awaitable as a reply that never comes.
const nothing = Object.assign(() => {}, { then: () => new Promise(() => {}) });
(window as unknown as { brigadier: unknown }).brigadier = new Proxy(bridge, { get: (target, key) => (key in target ? target[key as keyof typeof bridge] : key === "then" ? undefined : () => nothing) });
