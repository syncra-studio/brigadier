// Packs a mockup page, with the project's real components it imports, into one HTML file, whatever builds the project:
//   node pack.mjs <app root> <entry html> <out html> [cache folder]
// The last line on stdout is JSON: {ok, bytes, leftOut, biggest: [{name, bytes}], error}. A project with a Vite config is
// built by its own Vite and plugins; any other by a Vite fetched once into the cache folder, on the project's own packages.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { devNull, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";

const { existsSync, readFileSync, readdirSync, realpathSync } = fs;
const real = (p) => (existsSync(p) ? realpathSync(p) : resolve(p));
const [root, entry] = process.argv.slice(2, 4).map(real);
const out = resolve(process.argv[4] ?? "");
const cache = resolve(process.argv[5] ?? join(tmpdir(), "brigadier-mockup-kit"));
const inside = (dir, p) => {
  const path = relative(dir, p);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};
const above = function* (dir) {
  for (let d = dir; ; d = dirname(d)) {
    yield d;
    if (d === dirname(d)) return;
  }
};
const json = (file) => {
  // Comments and trailing commas out, strings kept whole: a tsconfig has both, and its "@/*" looks like a comment.
  const kept = (re) => (text) => text.replace(re, (m) => (m[0] === '"' ? m : ""));
  const bare = kept(/"(?:\\.|[^"\\])*"|\/\*.*?\*\/|\/\/[^\n]*/gs)(readFileSync(file, "utf8"));
  return JSON.parse(kept(/"(?:\\.|[^"\\])*"|,(?=\s*(?:\}|\]))/g)(bare).replace(/^\uFEFF/, ""));
};
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
class Plain extends Error {}

// The project: its packages, and what builds it.
const files = existsSync(root) ? readdirSync(root) : [];
// A config by its whole name first: a "vite.config.base.ts" beside it is only a part of it.
const file = (...starts) => files.find((f) => starts.some((s) => f.startsWith(s) && /^(\.[cm]?[jt]s)?$/.test(f.slice(s.length)))) ?? files.find((f) => starts.some((s) => f.startsWith(s)));
// Its repository or its workspace, whose other packages an app may use.
const top = (d) => [".git", "pnpm-workspace.yaml", "nx.json"].some((f) => existsSync(join(d, f))) || (existsSync(join(d, "package.json")) && json(join(d, "package.json")).workspaces);
const home = [...above(root)].find(top) ?? root;
const manifests = [...above(root)].filter((d) => inside(home, d) && existsSync(join(d, "package.json"))).map((d) => json(join(d, "package.json")));

/** An installed package's folder, as `from` finds it. */
const dirOf = (name, from = root) => {
  const at = [...above(from ?? root)].map((d) => join(d, "node_modules", name)).find((d) => existsSync(join(d, "package.json")));
  return at ? realpathSync(at) : null;
};
// A peer is often one of several an app may choose from: only an installed one is the project's.
const depsOf = (m) => ({ ...Object.fromEntries(Object.entries(m.peerDependencies ?? {}).filter(([name]) => dirOf(name))), ...m.devDependencies, ...m.dependencies });
const deps = Object.assign({}, ...manifests.map(depsOf).reverse());
const own = existsSync(join(root, "package.json")) ? depsOf(manifests[0]) : {};
const versionOf = (dir) => dir && json(join(dir, "package.json")).version;
/** Whether the project holds a package itself. React draws only with a react-dom of its own version, not one from a folder above. */
const holds = (name) => !!dirOf(name) && (name !== "react-dom" || versionOf(dirOf(name)) === versionOf(dirOf("react")));
/** Imports an installed package, or a part of it, as `from` finds it: Node alone resolves only from this file. */
async function load(id, from = root) {
  const [, name, sub] = /^((?:@.+?\/)?[^/]+)(.*)$/.exec(id);
  const dir = dirOf(name, from);
  if (!dir) throw new Plain(`This project's package ${name} is not installed. Install the project's packages, then try again.`);
  const { exports: e, main } = json(join(dir, "package.json"));
  const pick = (v) => (!v || typeof v === "string" ? v : Array.isArray(v) ? pick(v[0]) : pick(v.node ?? v.import ?? v["module-sync"] ?? v.default ?? v.require));
  const own = e && typeof e === "object" && Object.keys(e)[0]?.startsWith(".") ? e[`.${sub}`] : sub ? null : e;
  return import(pathToFileURL(join(dir, pick(own) ?? (sub || main || "index.js"))).href);
}
const plugin = async (id, from) => ((m) => m.default?.default ?? m.default ?? m)(await load(id, from));

// In a monorepo that keeps its packages at the top, only an app's own files tell what it is.
const is = (name, config) => name in own || (name in deps && !!file(config));
const angular = "@angular/core" in own || ("@angular/core" in deps && ([...above(root)].some((d) => existsSync(join(d, "angular.json"))) || (file("project.json") && /angular/.test(readFileSync(join(root, "project.json"), "utf8")))));
const kind = is("next", "next.config") ? "next"
  : is("nuxt", "nuxt.config") ? "nuxt"
  : is("astro", "astro.config") ? "astro"
  : file("vite.config") ? "vite"
  : angular ? "angular"
  : is("react-native", "metro.config") || is("expo", "app.json") ? "native"
  : "other";

/** Nothing is written in the user's project, whatever its plugins do at build: a write there is dropped. Vite's own copy
 *  of a config it reads is let through, as it imports it, and removes it at once. */
function readOnly() {
  const kept = (p) => {
    const at = resolve(p instanceof URL ? fileURLToPath(p) : String(p));
    return inside(home, at) && !inside(cache, at) && at !== out && !/\.timestamp-|\.vite-temp/.test(at);
  };
  const guard = (on, name, done) => {
    const run = on[name];
    if (run) on[name] = (...args) => ((/^(rename|copyFile|cp|symlink|link)/.test(name) && kept(args[1])) || (!/^(copyFile|cp|symlink|link)/.test(name) && kept(args[0])) ? done(args) : run.apply(on, args));
  };
  for (const name of ["writeFile", "appendFile", "mkdir", "rm", "rmdir", "unlink", "rename", "copyFile", "cp", "symlink", "link"]) {
    guard(fs.promises, name, async () => {});
    guard(fs, `${name}Sync`, () => {});
    guard(fs, name, (args) => process.nextTick(args.at(-1), null));
  }
  const { createWriteStream } = fs;
  fs.createWriteStream = (p, ...rest) => createWriteStream(kept(p) ? devNull : p, ...rest);
  syncBuiltinESMExports();
}

/** The folder holding these packages, fetched once. */
async function kit(packages) {
  const dir = join(cache, packages.map((p) => p.replace("/", "+")).sort().join("_"));
  if (existsSync(dir)) return dir;
  fs.mkdirSync(cache, { recursive: true });
  // Made beside its place and moved there whole, so two packs at once never share a half-made one.
  const made = fs.mkdtempSync(join(cache, "new-"));
  fs.writeFileSync(join(made, "package.json"), '{"private":true}');
  const npm = ["install", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", "--no-package-lock", ...packages];
  try {
    await promisify(execFile)(process.platform === "win32" ? "npm.cmd" : "npm", npm, { cwd: made, shell: process.platform === "win32" });
    fs.renameSync(made, dir);
  } catch (e) {
    fs.rmSync(made, { recursive: true, force: true });
    if (!existsSync(dir)) throw new Plain(`Could not fetch what packs this project, which needs npm and the internet once: ${(e.stderr || e.message).trim().split("\n")[0]}`);
  }
  return dir;
}

/** The paths of the project's tsconfig or jsconfig, with what it extends and refers to: [prefix, suffix, targets]. */
function tsPaths(folder) {
  const found = [];
  const seen = new Set();
  let base = null;
  let jsx;
  const read = (at) => {
    if (seen.has(at) || !existsSync(at)) return;
    seen.add(at);
    const { compilerOptions: o = {}, extends: up = [], references = [] } = json(at);
    const dir = dirname(at);
    jsx ??= o.jsxImportSource;
    if (o.baseUrl) base ??= resolve(dir, o.baseUrl);
    for (const [name, to] of Object.entries(o.paths ?? {})) {
      const [before, after] = name.split("*");
      // A path to a package's types is for tsc alone: there is no code to run there.
      found.push([before, after, to.filter((t) => !t.includes("/@types/")).map((t) => resolve(dir, o.baseUrl ?? ".", t))]);
    }
    for (const u of [up].flat()) if (u.startsWith(".")) read(resolve(dir, u.endsWith(".json") ? u : `${u}.json`));
    for (const { path } of references) read(resolve(dir, path.endsWith(".json") ? path : join(path, "tsconfig.json")));
  };
  for (const name of ["tsconfig.json", "jsconfig.json", "tsconfig.app.json", "tsconfig.base.json"]) read(join(folder, name));
  return { paths: found.sort((a, b) => b[0].length - a[0].length), base, jsx };
}
const ts = tsPaths(root);
const others = new Map();
/** The paths a file goes by: the app's, or its own package's elsewhere in the workspace. */
const pathsOf = (at) => {
  const dir = inside(root, at) ? null : [...above(dirname(at))].find((d) => inside(home, d) && existsSync(join(d, "tsconfig.json")));
  if (!dir) return ts;
  if (!others.has(dir)) others.set(dir, tsPaths(dir));
  return others.get(dir);
};

const IMAGE = /\.(svg|png|jpe?g|gif|webp|avif|ico)$/i;
const MIME = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav" };
const dataUri = (name, data) => `data:${MIME[extname(name).slice(1).toLowerCase()]};base64,${Buffer.from(data).toString("base64")}`;

const LEFT_OUT = "\0left-out";
const leftOut = new Set();
/** What every project needs: its paths from any folder, and no part it would load later. */
const common = {
  name: "mockup",
  enforce: "pre",
  // A part the page itself loads later is wanted, and so is one a plugin makes; one a component would is left out, and
  // draws nothing.
  resolveDynamicImport(id, importer) {
    if ((importer && inside(dirname(entry), importer.split("?")[0])) || String(id).startsWith("virtual:")) return null;
    leftOut.add(typeof id === "string" ? id : "(computed)");
    return LEFT_OUT;
  },
  async resolveId(id, importer, options) {
    if (id === LEFT_OUT) return id;
    if (!importer || /^[./\0]/.test(id) || importer.includes("/node_modules/")) return null;
    const { paths, base } = pathsOf(importer.split("?")[0]);
    const tries = paths.filter(([a, b]) => (b === undefined ? id === a : id.startsWith(a) && id.endsWith(b))).flatMap(([a, b, to]) => to.map((t) => t.replace("*", () => id.slice(a.length, id.length - (b?.length ?? 0)))));
    if (base) tries.push(join(base, id));
    for (const at of tries) {
      const hit = await this.resolve(at, importer, { ...options, skipSelf: true });
      if (hit) return hit;
    }
    return null;
  },
  load: (id) => (id === LEFT_OUT ? "export default () => null;" : null),
  transform(code, id) {
    // Astro records a picture's absolute path for its server to track. The page only needs its name.
    if (kind === "astro" && IMAGE.test(id)) return code.replace(JSON.stringify(id), () => JSON.stringify(basename(id)));
  },
};

// Small stand-ins for the parts of a framework that need its server or router: a page draws the same, and goes nowhere.
const REACT = `import * as R from "react"; const h = R.createElement; const no = () => {}; const url = (v) => typeof v === "string" ? v : v?.pathname ?? v?.src ?? "";
const router = { push: no, replace: no, back: no, forward: no, refresh: no, prefetch: async () => {}, dismiss: no, navigate: no, setParams: no, canGoBack: () => false, pathname: "/", asPath: "/", route: "/", query: {}, isReady: true, events: { on: no, off: no, emit: no } };`;
const STAND_INS = {
  next: {
    "next/image": `${REACT} export const getImageProps = ({ src, fill, priority, preload, quality, placeholder, blurDataURL, loader, unoptimized, overrideSrc, onLoadingComplete, ...p }) => ({ props: { ...p, src: src?.default?.src ?? url(src), style: fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...p.style } : p.style } }); export default R.forwardRef((p, ref) => h("img", { ...getImageProps(p).props, ref }));`,
    "next/link": `${REACT} export const useLinkStatus = () => ({ pending: false }); export default R.forwardRef(({ href, as, replace, scroll, shallow, prefetch, passHref, legacyBehavior, locale, onNavigate, transitionTypes, children, ...p }, ref) => legacyBehavior && R.isValidElement(children) ? R.cloneElement(children, { href: url(href), ...p }) : h("a", { ...p, href: url(href), ref }, children));`,
    "next/navigation": `${REACT} export const useRouter = () => router; export const usePathname = () => "/"; export const useSearchParams = () => new URLSearchParams(); export const useParams = () => ({}); export const useSelectedLayoutSegment = () => null; export const useSelectedLayoutSegments = () => []; export const useServerInsertedHTML = no; export const redirect = no; export const permanentRedirect = no; export const notFound = no; export const unstable_rethrow = no;`,
    "next/router": `${REACT} export const useRouter = () => router; export const withRouter = (C) => (p) => h(C, { ...p, router }); export default router;`,
    "next/dynamic": `${REACT} export default (from, more) => { const o = { ...(typeof from === "object" && !from.then ? from : { loader: from }), ...more }; const load = typeof o.loader === "function" ? o.loader : () => o.loader; const C = R.lazy(() => Promise.resolve(load()).then((m) => ({ default: m.default ?? m }))); return (p) => h(R.Suspense, { fallback: o.loading ? h(o.loading, {}) : null }, h(C, p)); };`,
    "next/head": "export default () => null;",
    "next/script": "export default () => null;",
    "next/form": `${REACT} export default ({ action, replace, scroll, prefetch, ...p }) => h("form", { ...p, action: typeof action === "string" ? action : undefined });`,
    "next/headers": "const none = { get: () => undefined, getAll: () => [], has: () => false, set() {}, delete() {}, forEach() {} }; export const cookies = async () => none; export const headers = async () => new Headers(); export const draftMode = async () => ({ isEnabled: false, enable() {}, disable() {} });",
    "next/cache": "const no = () => {}; export const revalidatePath = no, revalidateTag = no, updateTag = no, refresh = no, cacheLife = no, cacheTag = no, unstable_noStore = no; export const unstable_cache = (f) => f;",
    "next/server": "export const NextResponse = Response; export const NextRequest = Request; export const connection = async () => {}; export const after = () => {};",
    // Its faces come from the web as the page opens; the variable goes on the page itself, as its layout is not drawn.
    "next/font/google": `const style = (css) => document.head.append(Object.assign(document.createElement("style"), { textContent: css })); let n = 0;
export const face = (family, { variable, weight, style: s, fallback = [] } = {}) => { const c = \`mockup-font-\${n++}\`; const stack = [JSON.stringify(family), ...fallback].join(", "); style(\`.\${c}{font-family:\${stack}}\${variable ? \`:root{\${variable}:\${stack}}\` : ""}\`); return { className: c, variable: variable ? \`\${c}-variable\` : "", style: { fontFamily: stack } }; };
export default new Proxy({}, { get: (_, name) => (o = {}) => { const family = String(name).replaceAll("_", " "); const weights = [o.weight ?? "100..900"].flat().map((w) => w === "variable" ? "100..900" : w).sort(); const add = (w) => { const l = Object.assign(document.createElement("link"), { rel: "stylesheet", href: \`https://fonts.googleapis.com/css2?family=\${family.replaceAll(" ", "+")}\${w}&display=swap\` }); if (w) l.onerror = () => add(""); document.head.append(l); }; add(\`:wght@\${weights.join(";")}\`); return face(family, o); } });`,
    "next/font/local": `import { face } from "next/font/google"; let n = 0; export default (o) => { const family = \`mockup-local-\${n++}\`; for (const f of typeof o.src === "string" ? [{ path: o.src }] : o.src) document.fonts.add(new FontFace(family, \`url(\${f.path})\`, { weight: f.weight ?? o.weight ?? "100 900", style: f.style ?? o.style ?? "normal" })); return face(family, o); };`,
    "server-only": "export {};",
    "client-only": "export {};",
  },
  svelte: {
    "$app/environment": 'export const browser = true, dev = false, building = false, version = "";',
    "$app/navigation": "const no = () => {}, later = async () => {}; export const goto = later, invalidate = later, invalidateAll = later, refreshAll = later, preloadData = later, preloadCode = later, beforeNavigate = no, afterNavigate = no, onNavigate = no, pushState = no, replaceState = no, disableScrollHandling = no, snapshot = no;",
    "$app/state": 'export const page = { url: new URL("https://mockup.invalid/"), params: {}, route: { id: "/" }, status: 200, error: null, data: {}, form: undefined, state: {} }; export const navigating = { from: null, to: null, type: null }; export const updated = { current: false, check: async () => false };',
    "$app/stores": 'import { readable } from "svelte/store"; import * as s from "$app/state"; export const page = readable(s.page); export const navigating = readable(null); export const updated = { ...readable(false), check: async () => false }; export const getStores = () => ({ page, navigating, updated });',
    "$app/paths": 'export const base = "", assets = ""; export const resolve = (id, params = {}) => id.replace(/\\[+(?:\\.\\.\\.)?([^\\]=]+)[^\\]]*\\]+/g, (_, k) => params[k] ?? ""); export const resolveRoute = resolve; export const asset = (f) => f; export const match = async () => null;',
    "$app/forms": "export const enhance = (form) => { const stop = (e) => e.preventDefault(); form.addEventListener(\"submit\", stop); return { destroy: () => form.removeEventListener(\"submit\", stop) }; }; export const applyAction = async () => {}; export const deserialize = JSON.parse;",
  },
  astro: {
    // A picture stays as it is: what would resize it runs on a server.
    "virtual:image-service": 'import whole from "astro/assets/services/noop"; const { transform, parseURL, ...service } = whole; export default { ...service, getURL: ({ src }) => src?.src ?? src };',
    "virtual:astro:logger": 'export default null; export const level = "error";',
  },
  native: {
    "expo-router": `${REACT} import { Text } from "react-native"; const Pass = ({ children }) => typeof children === "function" ? null : children ?? null; const None = () => null;
export const Link = Object.assign(R.forwardRef(({ href, asChild, replace, push, dismissTo, prefetch, withAnchor, target, children, ...p }, ref) => asChild ? R.cloneElement(R.Children.only(children), p) : h(Text, { ...p, ref, href: url(href), hrefAttrs: { target }, role: "link" }, children)), { Trigger: Pass, Preview: None, Menu: None, MenuAction: None });
const nav = () => Object.assign(({ children }) => null, { Screen: None, Protected: Pass }); export const Stack = nav(), Tabs = nav(), Drawer = nav(); export const Slot = None, Redirect = None, ErrorBoundary = Pass, Head = None; export { router };
export const useRouter = () => router, usePathname = () => "/", useSegments = () => [], useLocalSearchParams = () => ({}), useGlobalSearchParams = () => ({}), useFocusEffect = no, useNavigation = () => ({ ...router, setOptions: no, addListener: () => no, isFocused: () => true }), useRootNavigationState = () => ({}), useIsFocused = () => true, withLayoutContext = (C) => C; export default {};`,
  },
};
STAND_INS.next["next/legacy/image"] = STAND_INS.next["next/image"];
STAND_INS.svelte["$app/env"] = STAND_INS.svelte["$app/environment"];

/** The page's own copy of the settings the project shows its browser code, never a server's secret. */
const publicEnv = (vite) => vite.loadEnv("production", root, ["NEXT_PUBLIC_", "REACT_APP_", "VUE_APP_", "NUXT_PUBLIC_", "EXPO_PUBLIC_", "PUBLIC_", "VITE_", "GATSBY_"]);

/** Answers a kind's stand-ins, and the names a page may take from them that no list holds. */
function standIns(which, env = {}) {
  const table = { ...STAND_INS[which] };
  const values = `export default ${JSON.stringify(env)}; export const env = ${JSON.stringify(env)}; ${Object.entries(env).map(([k, v]) => `export const ${k} = ${JSON.stringify(v)};`).join(" ")}`;
  if (which === "svelte") for (const id of ["$env/static/public", "$env/dynamic/public", "$app/env/public", "$env/static/private", "$env/dynamic/private"]) table[id] = values;
  return {
    name: "mockup-stand-ins",
    enforce: "pre",
    resolveId: (id) => (id in table ? `\0mockup:${id}` : which === "native" && id.startsWith("expo-router/") ? "\0mockup:expo-router" : null),
    load: (id) => (id.startsWith("\0mockup:") ? table[id.slice(8)] : null),
  };
}

/** What a webpack-built project's source may do that Vite's does not: JSX in .js, a picture as an object or a component. */
const webpackWays = (vite, jsx) => ({
  name: "mockup-webpack-ways",
  enforce: "pre",
  async transform(code, id) {
    const [at] = id.split("?");
    if (at.includes("/node_modules/") || !/\.[cm]?[jt]sx?$/.test(at)) return null;
    // A server action's file never reaches a browser: only its names do.
    if (/^(?:\s|\/\/[^\n]*|\/\*.*?\*\/)*(?:"|')use server/s.test(code)) {
      const names = [...code.matchAll(/export\s+(?:async\s+)?(?:function|const|let)\s+([\w$]+)/g)].map((m) => `export const ${m[1]} = async () => {};`);
      return { code: `${names.join("\n")}\nexport default async () => {};`, map: null };
    }
    let text = code.replace(/import\s*\{([^}]*)\}\s*from\s*(?:"|')next\/font\/google["'];?/g, (_, names, n) => `import mockupFonts${n} from "next/font/google"; const {${names.replace(/\s+as\s+/g, ": ")}} = mockupFonts${n};`);
    if (/["']next\/font\/local["']/.test(text)) text = text.replace(/\b(src|path)(\s*:\s*)(["'])(\.{0,2}\/[^"']+)\3/g, (_, key, colon, q, p) => `${key}${colon}new URL(${q}${p}${q}, import.meta.url).href`);
    if (at.endsWith(".js") && /<[A-Za-z>]/.test(text)) return vite.transformWithOxc(text, at, { lang: "jsx", jsx });
    return text === code ? null : { code: text, map: null };
  },
});
/** Next's picture import is an object; webpack's React also gives an svg as a component. */
const pictures = (asObject) => ({
  name: "mockup-pictures",
  enforce: "post",
  transform(code, id) {
    if (!IMAGE.test(id) || !code.startsWith("export default ")) return null;
    if (asObject) return { code: code.replace(/^export default ([\s\S]*?);?\s*$/, (_, v) => `const src = ${v}; export default { src };`), map: null };
    if (!id.endsWith(".svg") || !("react" in deps)) return null;
    const svg = JSON.stringify(readFileSync(id, "utf8").replace(/<\?xml[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>/gi, ""));
    return { code: `import { createElement } from "react"; ${code}\nexport const ReactComponent = ({ title, ...p }) => createElement("span", { ...p, dangerouslySetInnerHTML: { __html: ${svg} } });`, map: null };
  },
});

/** Nuxt's own ways on plain Vue: its paths, its components by name, and what it imports by itself. */
async function nuxt(config) {
  const from = dirOf("nuxt");
  const { loadNuxtConfig } = await load("@nuxt/kit", from);
  const o = await loadNuxtConfig({ cwd: root });
  const { createUnimport } = await load("unimport", from);
  const own = `import { h, ref, reactive, computed, shallowRef } from "vue"; const no = () => {}; const later = async () => {};
const route = reactive({ path: "/", fullPath: "/", name: "index", hash: "", params: {}, query: {}, meta: {}, matched: [] }); const router = { push: later, replace: later, back: no, forward: no, go: no, resolve: (to) => ({ href: typeof to === "string" ? to : to?.path ?? "#" }), currentRoute: ref(route), beforeEach: no, afterEach: no };
const kept = {}; const app = { provide: no, hook: no, callHook: later, runWithContext: (f) => f(), payload: {}, isHydrating: false }; const answer = (o) => { const r = { data: ref(o?.default?.() ?? null), pending: ref(false), status: ref("idle"), error: ref(null), refresh: later, execute: later, clear: no }; return Object.assign(Promise.resolve(r), r); };
export const useRoute = () => route, useRouter = () => router, navigateTo = later, abortNavigation = no, useNuxtApp = () => app, useRuntimeConfig = () => (${JSON.stringify({ public: o.runtimeConfig?.public ?? {}, app: { baseURL: "/" } })}), useAppConfig = () => ({}), useState = (key, init) => { if (typeof key === "function") [key, init] = [String(key), key]; return kept[key] ??= ref(init?.()); }, useCookie = (_, o) => ref(o?.default?.()), useFetch = (_, o) => answer(o), useLazyFetch = useFetch, useAsyncData = (...a) => answer(a.at(-1)), useLazyAsyncData = useAsyncData, useNuxtData = () => ({ data: ref(null) }), $fetch = later, useHead = no, useSeoMeta = no, useServerSeoMeta = no, useHeadSafe = no, definePageMeta = no, useError = () => ref(null), createError = (e) => Object.assign(new Error(e?.message ?? e), e), showError = no, clearError = later, useRequestURL = () => new URL("https://mockup.invalid/"), useRequestHeaders = () => ({}), useRequestEvent = no, defineNuxtPlugin = (p) => p, defineNuxtRouteMiddleware = (m) => m, defineNuxtComponent = (c) => c, onNuxtReady = (f) => f(), refreshNuxtData = later, clearNuxtData = no, callOnce = async (...a) => a.at(-1)(), useLoadingIndicator = () => ({ progress: ref(0), isLoading: ref(false), start: no, finish: no, clear: no }), useColorMode = () => reactive({ preference: "light", value: "light" });
const slot = (_, { slots }) => () => slots.default?.({}); const a = ({ to, href, external, noPrefetch, prefetch, activeClass, exactActiveClass, replace, custom, ...p }, { slots }) => { const at = to ?? href; const link = typeof at === "string" ? at : at?.path ?? "#"; return custom ? slots.default?.({ href: link, navigate: no, isActive: false }) : h("a", { ...p, href: link }, slots.default?.()); };
export const NuxtLink = Object.assign(a, { inheritAttrs: false }), RouterLink = NuxtLink, ClientOnly = { setup: slot }, DevOnly = () => null, NuxtLayout = { setup: slot }, NuxtPage = () => null, NuxtErrorBoundary = { setup: slot }, NuxtLoadingIndicator = () => null, NuxtRouteAnnouncer = () => null, NuxtImg = ({ placeholder, preset, format, quality, sizes, ...p }) => h("img", p), NuxtPicture = NuxtImg, Icon = (p) => h("span", p);`;
  const names = [...own.matchAll(/(?<=[\s,])([$\w]+) = /g)].map((m) => m[1]);
  // A component's name is its folders and its file, each word once.
  const parts = {};
  const pascal = (s) => s.split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1));
  const given = Array.isArray(o.components) ? o.components : o.components?.dirs ?? [];
  const dirs = (given.length ? given : ["~/components"]).map((d) => (typeof d === "string" ? { path: d } : d));
  const alias = Object.entries(o.alias).map(([k, v]) => [k, v.replace(/\/$/, "")]).sort((a, b) => b[0].length - a[0].length);
  const at = (p) => alias.reduce((s, [k, v]) => (s === k || s.startsWith(`${k}/`) ? v + s.slice(k.length) : s), p);
  for (const { path, prefix = "", pathPrefix = true } of dirs) {
    const dir = resolve(o.srcDir, at(path));
    for (const f of existsSync(dir) ? readdirSync(dir, { recursive: true }) : []) {
      if (!/\.(vue|[jt]sx?)$/.test(f) || /\.d\.ts$/.test(f)) continue;
      const folders = pathPrefix ? pascal(dirname(f)) : [];
      const own = pascal(basename(f).replace(/(\.(client|global))?\.\w+$/, "").replace(/^index$/i, ""));
      while (own.length && folders.length && folders.slice(-own.length).join() === own.join()) folders.splice(-own.length);
      parts[pascal(prefix).concat(folders, own).join("")] ??= join(dir, f);
    }
  }
  const scan = ["composables", "utils"].map((d) => join(o.srcDir, d)).concat((o.imports?.dirs ?? []).map((d) => resolve(o.srcDir, at(d))));
  const auto = createUnimport({ presets: ["vue"], imports: names.map((name) => ({ name, from: "#mockup-nuxt" })), dirs: scan.filter(existsSync), addons: { vueTemplate: true } });
  await auto.init();
  // A template's "~/assets/a.svg" comes out of Vue as "assets/a.svg".
  ts.base ??= o.srcDir;
  config.resolve.alias.push(...alias.map(([k, v]) => ({ find: new RegExp(`^${escape(k)}(?=/|$)`), replacement: v })));
  return [...(o.vite?.plugins ?? []), {
    name: "mockup-nuxt",
    enforce: "post",
    resolveId: { order: "pre", handler: (id) => (id === "#mockup-nuxt" || id === "#imports" || id === "#app" || id === "nuxt/app" ? `\0${id}` : id === "#components" ? "\0#components" : null) },
    async load(id) {
      if (id === "\0#mockup-nuxt") return own;
      if (id === "\0#components") return `export * from "#mockup-nuxt"; ${Object.entries(parts).map(([n, p]) => `export { default as ${n} } from ${JSON.stringify(p)};`).join("\n")}`;
      return /^\0(#imports|#app|nuxt\/app)$/.test(id) ? `export * from "vue"; export * from "#mockup-nuxt"; ${await auto.toExports()}` : null;
    },
    async transform(code, id) {
      if (id.startsWith("\0") || id.includes("/node_modules/") || !/\.(vue|[cm]?[jt]sx?)(\?|$)/.test(id) || /type=style/.test(id)) return null;
      const used = [];
      const text = code.replace(/_resolveComponent\("([^"]+)"[^)]*\)/g, (all, tag) => {
        const name = pascal(tag).join("").replace(/^Lazy(?=[A-Z])/, "");
        const file = parts[name];
        if (!file && !names.includes(name)) return all;
        used.push(file ? `import _mockup_${name} from ${JSON.stringify(file)};` : `import { ${name} as _mockup_${name} } from "#mockup-nuxt";`);
        return `_mockup_${name}`;
      });
      const done = await auto.injectImports([...new Set(used), text].join("\n"), id);
      return { code: done.code, map: null };
    },
  }];
}

/** Angular's own compiler, ahead of time: each file a page reaches, with its templates and styles in it. */
async function angularParts(vite) {
  const from = dirOf("@angular/compiler-cli");
  const ng = await load("@angular/compiler-cli");
  const babel = await plugin("@babel/core", from);
  const linker = await plugin("@angular/compiler-cli/linker/babel");
  const tsconfig = ["tsconfig.app.json", "tsconfig.json"].map((f) => join(root, f)).find(existsSync);
  const made = new Map();
  let config;
  async function compile(at) {
    const options = { ...(tsconfig ? ng.readConfiguration(tsconfig).options : {}), noEmit: false, noEmitOnError: false, declaration: false, declarationMap: false, composite: false, incremental: false, tsBuildInfoFile: undefined, sourceMap: false, inlineSourceMap: false, inlineSources: false, outDir: undefined, importHelpers: false, compilationMode: "full" };
    const host = ng.createCompilerHost({ options });
    host.readResource = (f) => readFileSync(f, "utf8");
    host.transformResource = async (css, { type, resourceFile, containingFile }) => (type === "style" ? { content: (await vite.preprocessCSS(css, resourceFile ?? `${containingFile}.css`, config)).code } : null);
    host.writeFile = (_, text, _bom, _error, sources) => sources?.[0] && made.set(real(sources[0].fileName), text);
    const program = ng.createProgram({ rootNames: [at], options, host });
    await program.loadNgStructureAsync();
    const wrong = [...program.getTsSyntacticDiagnostics(), ...program.getNgStructuralDiagnostics()].find((d) => d.category === 1);
    if (wrong) throw new Error(ng.formatDiagnostics([wrong]));
    program.emit();
  }
  return {
    name: "mockup-angular",
    enforce: "pre",
    configResolved: (c) => void (config = c),
    async load(id) {
      if (!/\.ts$/.test(id) || id.includes("/node_modules/") || id.startsWith("\0")) return null;
      const at = real(id);
      if (!made.has(at)) await compile(at);
      const code = made.get(at);
      return code && deps["zone.js"] && /\b(bootstrap|create)Application\b|bootstrapModule/.test(code) ? `import "zone.js";\n${code}` : code;
    },
    async transform(code, id) {
      if (!id.includes("/node_modules/") || !code.includes("ɵɵngDeclare")) return null;
      const done = await babel.transformAsync(code, { filename: id, configFile: false, babelrc: false, compact: false, plugins: [[linker, { linkerJitMode: false }]] });
      return { code: done.code, map: null };
    },
  };
}

const NO_NATIVE = `const none = new Proxy({}, { get: (_, k) => (typeof k === "symbol" || k === "then" ? undefined : k === "addListener" ? () => ({ remove() {} }) : () => undefined) });
export const requireNativeModule = () => none, requireOptionalNativeModule = () => null;`;
const settings = async (at) => ((m) => m.default?.default ?? m.default ?? m)(await import(pathToFileURL(at).href));
/** What the project's own Metro settings do to a file it builds and to a name it imports, where they do anything. */
async function metroOf() {
  const at = file("metro.config");
  if (!at) return {};
  const made = await settings(join(root, at));
  const config = typeof made === "function" ? await made({}) : await made;
  const own = config?.transformer?.babelTransformerPath;
  const its = own && inside(root, own) && !own.includes("node_modules") ? await settings(own) : null;
  return { transform: its?.transform, resolve: config?.resolver?.resolveRequest };
}

/** React Native on the web: the project's own Babel preset, and its required pictures as imports. */
async function nativeParts() {
  const expo = dirOf("expo");
  const preset = dirOf("babel-preset-expo", expo ?? root) ?? dirOf("@react-native/babel-preset");
  const babel = await plugin("@babel/core", preset ?? root);
  const configured = file("babel.config", ".babelrc");
  // Settings made for a phone may not run here: the page then goes without them.
  const metro = await metroOf().catch(() => ({}));
    return {
    name: "mockup-native",
    enforce: "pre",
    async resolveId(id, importer) {
      if (id.startsWith("react-native/")) return "\0native-inside";
      if (!importer || importer.startsWith("\0") || !metro.resolve) return null;
      const to = await (async () => metro.resolve({ originModulePath: importer.split("?")[0], resolveRequest: () => null }, id, "web"))().catch(() => null);
      return to?.type === "sourceFile" ? to.filePath : null;
    },
    load: (id) => (id === "\0native-inside" ? "export default {};" : null),
    async transform(code, id) {
      const [at] = id.split("?");
      const [, inPackage] = /.*\/node_modules\/(.*)$/.exec(at) ?? [];
      if (id.startsWith("\0") || !/\.[cm]?[jt]sx?$/.test(at) || (inPackage && (!/native|expo/.test(inPackage) || /^react-native-web\//.test(inPackage)))) return null;
      // A part of the phone itself is not in a page: what asks for one gets a part that does nothing.
      if (/\/expo-modules-core\/.*\/requireNativeModule(\.web)?\.[jt]s$/.test(at)) return { code: NO_NATIVE, map: null };
      if (/\/expo-modules-core\/.*\/NativeViewManagerAdapter\.[jt]sx?$/.test(at)) return { code: "export const requireNativeViewManager = () => ({ children }) => children ?? null;", map: null };
      const its = inPackage || !metro.transform ? null : await metro.transform({
        filename: at, src: code, plugins: [],
        options: { platform: "web", dev: false, projectRoot: root, type: "module", enableBabelRCLookup: true, experimentalImportSupport: true, publicPath: "/" },
      });
      const done = its ? await babel.transformFromAstAsync(its.ast, code, { filename: at, cwd: root, root, babelrc: false, configFile: false, compact: false }) : await babel.transformAsync(code, {
        filename: at, cwd: root, root, babelrc: false, configFile: configured ? join(root, configured) : false, presets: configured || !preset ? [] : [preset], compact: false, sourceMaps: false,
        caller: { name: "metro", bundler: "metro", platform: "web", projectRoot: root, isDev: false, isNodeModule: !!inPackage, supportsStaticESM: true, supportsDynamicImport: true },
      });
      const pictures = [];
      const text = done.code.replace(/\brequire\(\s*(["'])([^"']+\.(?:svg|png|jpe?g|gif|webp|ttf|otf|mp4|mp3))\1\s*\)/g, (_, q, p) => `_picture${pictures.push(p) - 1}`);
      return { code: pictures.map((p, i) => `import _picture${i} from ${JSON.stringify(p)};\n`).join("") + text, map: null };
    },
  };
}

/** Tailwind as the project has it, where the bundler left out brought it in: 4 by its Vite plugin, 3 by PostCSS. */
async function tailwind(config, packages) {
  const dir = dirOf("tailwindcss");
  if (!dir || [config.plugins].flat(9).some((p) => p?.name?.startsWith("@tailwindcss/vite"))) return;
  const at = [...above(root)].filter((d) => inside(home, d)).flatMap((d) => readdirSync(d).filter((f) => /^(postcss\.config\.|\.postcssrc)/.test(f)).map((f) => join(d, f)))[0];
  if (at || manifests[0]?.postcss) {
    // Next takes its plugins as names in a list, which PostCSS's own reader does not.
    const found = at && /\.[cm]?js$/.test(at) ? (await import(pathToFileURL(at).href)).default : null;
    if (!Array.isArray(found?.plugins)) return;
    const named = found.plugins.map(async (p) => (typeof p === "string" ? (await plugin(p))() : Array.isArray(p) && typeof p[0] === "string" ? (await plugin(p[0]))(p[1]) : p));
    config.css.postcss = { plugins: await Promise.all(named) };
  } else if (!("tailwindcss" in deps) && !file("tailwind.config")) {
    // Another package's own.
  } else if (Number.parseInt(versionOf(dir)) >= 4) {
    packages.push(`@tailwindcss/vite@${versionOf(dir)}`);
    return (at) => plugin("@tailwindcss/vite", at).then((p) => p());
  } else {
    const prefixer = dirOf("autoprefixer") ? [(await plugin("autoprefixer"))()] : [];
    config.css.postcss = { plugins: [(await plugin("tailwindcss"))(), ...prefixer] };
  }
}

/** The aliases of a webpack config of the project's own. */
async function webpackAliases() {
  const at = file("webpack.config");
  if (!at) return [];
  try {
    let c = (await import(pathToFileURL(join(root, at)).href)).default;
    if (typeof c === "function") c = await c({}, { mode: "production" });
    const alias = Object.entries([c].flat()[0]?.resolve?.alias ?? {}).filter(([, to]) => typeof to === "string");
    return alias.map(([k, to]) => ({ find: new RegExp(k.endsWith("$") ? `^${escape(k.slice(0, -1))}$` : `^${escape(k)}(?=/|$)`), replacement: to }));
  } catch {
    // One that runs only in its own build: the page's error then names the path it could not find.
    return [];
  }
}

const viteOf = async (dir) => import(pathToFileURL(join(dir, "dist/node/index.js")).href);

/** Vite, and its settings for this project before the page's own. */
async function setUp() {
  if (kind === "vite") {
    const dir = dirOf("vite");
    if (!dir) throw new Plain("This project's Vite is not installed. Install the project's packages, then try again.");
    const vite = await viteOf(dir);
    const { config } = await vite.loadConfigFromFile({ command: "build", mode: "production" }, join(root, file("vite.config")), root);
    // A framework's plugins that take the build over go: the parts they are made of stay.
    const taken = /sveltekit|^react-router|^remix|tanstack.*start|^solid-start|^nitro|^vite-plugin-(pwa|electron|checker)|^vite:dts|^vike/;
    const all = await flat(config.plugins);
    config.plugins = all.filter((p) => !taken.test(p.name));
    if ("@sveltejs/kit" in deps) {
      config.plugins.push(standIns("svelte", vite.loadEnv("production", root, "PUBLIC_")));
      config.resolve = vite.mergeConfig({ alias: { $lib: join(root, "src/lib") } }, config.resolve ?? {}, false);
      config.publicDir ??= "static";
    }
    return { vite, config };
  }
  if (kind === "astro") {
    const from = dirOf("astro");
    const vite = await viteOf(dirOf("vite", from));
    const { getViteConfig } = await load("astro/config");
    const config = await getViteConfig({}, { root, logLevel: "error" })({ command: "build", mode: "production" });
    config.plugins = (await flat(config.plugins)).filter((p) => !/^(virtual:astro:|@astro\/|astro-manifest|astro:(environment|routes|static-paths|app|server|adapter|scripts|container|chromedevtools|dev-|hmr|head|html|integration|watcher))/.test(p.name));
    // Astro empties its own components and pictures for a browser. Asked as a server, it makes them, and its container
    // draws them on the page.
    const but = (on, key, value) => new Proxy(on, { get: (_, k) => (k === key ? value : typeof on[k] === "function" ? on[k].bind(on) : on[k]) });
    const asServer = (name, hook) => {
      const on = config.plugins.find((p) => p.name === name)?.[hook];
      const run = on?.handler;
      if (run) on.handler = function (...args) {
        const { environment } = this;
        const server = but(but(environment, "config", but(environment.config, "consumer", "server")), "name", "ssr");
        return run.apply(but(this, "environment", server), args);
      };
    };
    asServer("astro:build", "transform");
    asServer("astro:assets", "resolveId");
    asServer("astro:assets", "load");
    asServer("astro:assets:esm", "load");
    config.plugins.push(standIns("astro"));
    return { vite, config };
  }
  const source = "react" in deps ? undefined : "vue" in deps ? "vue" : "preact" in deps ? "preact" : undefined;
  const jsx = { runtime: "automatic", importSource: ts.jsx ?? source ?? "react" };
  const config = { plugins: [], css: {}, resolve: { alias: [{ find: /^~(?=[^/])/, replacement: "" }], tsconfigPaths: true, dedupe: ["react", "react-dom", "vue"].filter(holds) }, oxc: { jsx }, define: {} };
  const packages = ["vite@8.4.5", "sass@2.3.0"];
  if ("vue" in deps || kind === "nuxt") packages.push("@vitejs/plugin-vue@6.1.2", `vue@${versionOf(dirOf("vue", dirOf("nuxt") ?? root))}`);
  if (kind === "nuxt") config.plugins.push(...(await nuxt(config)));
  if (kind === "native" && !holds("react-native-web")) packages.push("react-native-web@0.22.0");
  if (kind === "native" && !holds("react-dom") && dirOf("react")) packages.push(`react-dom@${versionOf(dirOf("react"))}`);
  config.plugins = await flat(config.plugins);
  const styles = await tailwind(config, packages);
  const at = await kit(packages);
  const vite = await viteOf(join(at, "node_modules/vite"));
  if (packages.some((p) => p.startsWith("@vitejs/plugin-vue"))) {
    const compiler = await load("vue/compiler-sfc", dirOf("vue") ? root : dirOf("nuxt"));
    config.plugins.unshift((await plugin("@vitejs/plugin-vue", at))({ compiler }));
  }
  if ("svelte" in deps && dirOf("@sveltejs/vite-plugin-svelte")) config.plugins.push(...(await flat((await load("@sveltejs/vite-plugin-svelte")).svelte())));
  if ("solid-js" in deps && dirOf("vite-plugin-solid")) config.plugins.push((await plugin("vite-plugin-solid"))());
  if (styles) config.plugins.push(...[await styles(at)].flat());
  const env = publicEnv(vite);
  Object.assign(config.define, { "process.env": "{}", global: "globalThis" }, Object.fromEntries(Object.entries(env).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])));
  config.plugins.push(webpackWays(vite, jsx), pictures(kind === "next"));
  if (kind === "next") config.plugins.push(standIns("next"));
  if (kind === "other" && "vue" in deps) config.resolve.alias.push({ find: /^@(?=\/)/, replacement: join(root, "src") });
  config.resolve.alias.push(...(await webpackAliases()));
  if (kind === "angular") {
    config.plugins.push(await angularParts(vite));
    Object.assign(config.define, { ngDevMode: "false", ngJitMode: "false", ngI18nClosureMode: "false" });
  }
  if (kind === "native") {
    config.plugins.push(standIns("native"), await nativeParts());
    config.resolve.alias.push(
      { find: /^react-native$/, replacement: "react-native-web" },
      { find: /^@react-native\/assets-registry\/registry$/, replacement: "react-native-web/dist/modules/AssetRegistry" },
      // Its older releases kept a second copy of every file there, which the animation library still asks for.
      { find: /^react-native-web\/dist\/cjs\//, replacement: "react-native-web/dist/" },
    );
    config.resolve.extensions = [".web.tsx", ".web.ts", ".web.jsx", ".web.js", ".web.mjs", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".json"];
    Object.assign(config.define, { __DEV__: "false", "process.env.EXPO_OS": '"web"' });
  }
  // What the project does not hold itself comes from what was fetched for it.
  config.plugins.push({
    name: "mockup-kit",
    enforce: "pre",
    resolveId(id, importer, options) {
      if (kind !== "native") return null;
      const ours = /^(react-native-web|react-dom)(\/|$)/.exec(id);
      return ours && !holds(ours[1]) ? this.resolve(id, join(at, "package.json"), { ...options, skipSelf: true }) : null;
    },
  });
  return { vite, config };
}
const flat = async (list) => {
  const got = await list;
  return Array.isArray(got) ? (await Promise.all(got.map(flat))).flat() : got ? [got] : [];
};

const LOCAL = new RegExp(`(["'\`(=\\s,])(\\.{0,2}/[^"'\`()\\s\\\\?#<>,]+\\.(?:${Object.keys(MIME).join("|")}))(?:\\?[^"'\`()\\s#<>]*)?(?=["'\`)\\s,#>])`, "gi");

/** The built page as one file: its script, styles and pictures inside it; what is on the web stays there. */
function oneFile(outputs, publicDir) {
  const made = new Map(outputs.map((o) => [`/${o.fileName}`, o]));
  const page = outputs.find((o) => o.fileName.endsWith(".html"));
  const from = dirname(entry);
  const local = (src) => {
    const path = decodeURI(src.split(/[?#]/)[0]);
    if (/^([a-z]+:|\/\/)/i.test(path)) return null;
    const own = made.get(path);
    if (own) return own.code ?? own.source;
    const at = [publicDir && path.startsWith("/") && join(publicDir, path), path.startsWith("/") ? join(root, path) : join(from, path)].find((p) => p && inside(home, p) && existsSync(p) && fs.statSync(p).isFile());
    return at ? readFileSync(at) : null;
  };
  // Only a file that is really there: any other text that looks like a path stays as it is.
  const filled = (text) => String(text).replace(LOCAL, (all, before, path) => {
    const data = local(path);
    return data === null ? all : before + dataUri(path, data);
  });
  // Neither may end its own tag early, nor open a comment the page would read on from.
  const script = (code) => filled(code).replace(/<(?=\/script|!--)/gi, "\\x3C");
  // Only the styles the page links: a plugin of the project's may put out others, for pages of its own.
  const styles = [];
  let html = String(page.source).replace(/<link\b[^>]*>/gi, (tag) => {
    const href = /\bhref=["']?([^"'\s>]+)/i.exec(tag)?.[1];
    if (!href || !/\brel=["']?(stylesheet|modulepreload)/i.test(tag) || local(href) === null) return tag;
    if (/stylesheet/i.test(tag)) styles.push(String(local(href)));
    return "";
  });
  const css = styles.length ? `<style>${filled(styles.join("\n")).replace(/<(?=\/style)/gi, "\\3C ")}</style>` : "";
  // Before the scripts go in: their text may hold a "</head>" of its own.
  html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, () => `${css}</head>`) : css + html;
  html = html.replace(/<script\b([^>]*?)\ssrc=(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>\s*<\/script>/gi, (tag, a, b, c, d, rest) => {
    const code = local(b ?? c ?? d);
    return code === null ? tag : `<script${`${a}${rest}`.replace(/\s(crossorigin|integrity)(=("[^"]*"|\S+))?/g, "")}>${script(code)}</script>`;
  });
  return html.split(/(<script\b[\s\S]*?<\/script>)/i).map((part, i) => (i % 2 ? part : filled(part))).join("");
}

/** The biggest parts of the page, a package as one. */
function biggest(outputs) {
  const sizes = new Map();
  const add = (name, bytes) => bytes && sizes.set(name, (sizes.get(name) ?? 0) + bytes);
  for (const o of outputs) {
    if (o.fileName.endsWith(".css")) add("styles", Buffer.byteLength(o.source));
    for (const [id, m] of Object.entries(o.modules ?? {})) {
      const inPackage = /.*\/node_modules\/((?:@.+?\/)?[^/]+)/.exec(id);
      add(inPackage?.[1] ?? (id.startsWith("\0") ? "its build's helpers" : relative(root, id.split("?")[0])), m.renderedLength);
    }
  }
  return [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, bytes]) => ({ name, bytes }));
}

async function pack() {
  if (!existsSync(entry)) throw new Plain(`There is no page at ${entry}.`);
  if (existsSync(join(home, ".pnp.cjs"))) throw new Plain("This project keeps its packages in Yarn's Plug'n'Play files, which a mockup cannot read.");
  const names = Object.keys(deps);
  if (names.length && !names.some((d) => dirOf(d))) throw new Plain("This project's packages are not installed. Install them, then try again.");
  process.chdir(root);
  process.env.NODE_ENV = "production";
  readOnly();
  const { vite, config } = await setUp();
  // A plugin's work after a build is for the project's own output, never a page's.
  for (const p of await flat(config.plugins)) for (const hook of ["writeBundle", "closeBundle"]) if (p[hook]) p[hook] = undefined;
  let publicDir;
  const result = await vite.build({
    ...config, root, configFile: false, base: "/", mode: "production", logLevel: "error", clearScreen: false, cacheDir: join(tmpdir(), "brigadier-mockup-vite"),
    plugins: [common, ...[config.plugins].flat(), { name: "mockup-end", configResolved: (c) => void (publicDir = c.publicDir) }],
    environments: { ssr: {} }, builder: undefined, ssr: undefined,
    build: {
      write: false, assetsInlineLimit: 1e9, cssCodeSplit: false, modulePreload: false, copyPublicDir: false, reportCompressedSize: false, target: "esnext",
      rollupOptions: { input: entry, shimMissingExports: true, output: Number.parseInt(vite.version) >= 8 ? { codeSplitting: false } : { inlineDynamicImports: true } },
    },
  });
  const outputs = [result].flat().flatMap((r) => r.output);
  fs.mkdirSync(dirname(out), { recursive: true });
  fs.writeFileSync(out, oneFile(outputs, publicDir));
  return { biggest: biggest(outputs) };
}

/** What stopped it, in one sentence, with the file it was in. */
function reason(e) {
  if (e instanceof Plain) return e.message;
  const first = e.errors?.[0] ?? e;
  const said = stripVTControlCharacters(String(first.message ?? first)).trim();
  const missing = /(?:failed to resolve import|Could not resolve|Cannot find (?:module|package)) ["']([^"']+)["'](?:[^\n]*? (?:from|in) (["']?)([^\n]+?)\2(?:\. |\.?$))?/im.exec(said);
  const at = (p) => (p ? ` in ${relative(root, p.split("?")[0]) || p}` : "");
  if (missing) return `Could not find "${missing[1]}", which the page needs${at(missing[3] ?? first.id)}.`;
  const lines = said.split("\n").map((l) => l.trim()).filter((l) => l && !/^(Build failed with|\[plugin)/i.test(l));
  return `The project's parts did not build${at(first.id ?? first.loc?.file)}: ${(lines[0] ?? "no reason given").slice(0, 400)}`;
}

let answer;
try {
  const { biggest } = await pack();
  answer = { ok: true, bytes: fs.statSync(out).size, leftOut: [...leftOut], biggest, error: null };
} catch (e) {
  console.error(stripVTControlCharacters(e.stack ?? String(e)));
  answer = { ok: false, bytes: 0, leftOut: [...leftOut], biggest: [], error: reason(e) };
}
// A plugin may leave something running, so it ends here, once its answer is out.
process.stdout.write(`\n${JSON.stringify(answer)}\n`, () => process.exit(answer.ok ? 0 : 1));
