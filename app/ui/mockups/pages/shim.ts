// Mockup only, loaded first: a stand-in for Electron's preload on real.html. Nothing in it answers: callable as an
// unsubscribe, awaitable as a reply that never comes.
const nothing = Object.assign(() => {}, { then: () => new Promise(() => {}) });
const bridge = { platform: "darwin" };
(window as unknown as { brigadier: unknown }).brigadier = new Proxy(bridge, { get: (target, key) => (key in target ? target[key as keyof typeof bridge] : key === "then" ? undefined : () => nothing) });
