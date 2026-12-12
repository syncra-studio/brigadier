// Mockup only, loaded first: a stand-in for Electron's preload, so the real app's main.tsx runs in a plain page. Every
// call answers nothing, ever: callable as an unsubscribe, awaitable (and catchable) as a reply that never comes.
const never = new Promise(() => {});
const nothing = Object.assign(() => {}, { then: never.then.bind(never), catch: never.catch.bind(never), finally: never.finally.bind(never) });
const bridge = new Proxy({ platform: "darwin" } as Record<string, unknown>, { get: (target, key) => (key in target ? target[key as string] : key === "then" ? undefined : () => nothing) });
Object.assign(window, { brigadier: bridge, brigadierShell: bridge });
