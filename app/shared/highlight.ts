// A code block's colours for both apps: highlight.js's classes, each app drawing them in the theme's syntax colours.
import type { HLJSApi, LanguageFn } from "highlight.js";
import { useEffect, useMemo, useState } from "react";

// Loaded on the first code block, so the app starts without it.
let ready: Promise<HLJSApi> | undefined;
let hljs: HLJSApi | undefined;
const MAX_CACHE = 300;
const cache = new Map<string, string | null>();

const LANGUAGES: Record<string, () => Promise<{ default: LanguageFn }>> = {
  typescript: () => import("highlight.js/lib/languages/typescript"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  rust: () => import("highlight.js/lib/languages/rust"),
  python: () => import("highlight.js/lib/languages/python"),
  bash: () => import("highlight.js/lib/languages/bash"),
  json: () => import("highlight.js/lib/languages/json"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
  ini: () => import("highlight.js/lib/languages/ini"),
  css: () => import("highlight.js/lib/languages/css"),
  xml: () => import("highlight.js/lib/languages/xml"),
  go: () => import("highlight.js/lib/languages/go"),
  sql: () => import("highlight.js/lib/languages/sql"),
  diff: () => import("highlight.js/lib/languages/diff"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
};
const ALIASES: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", rs: "rust", py: "python", sh: "bash", shell: "bash", zsh: "bash", yml: "yaml", toml: "ini", html: "xml", md: "markdown", patch: "diff" };

const resolveName = (language: string) => ALIASES[language.toLowerCase()] ?? language.toLowerCase();
function keep(key: string, html: string | null): string | null {
  cache.delete(key);
  cache.set(key, html);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  return html;
}

/** Synchronous highlight when cached or already loaded; `undefined` when its grammar still needs to load. */
export function highlightSync(code: string, language: string): string | null | undefined {
  if (!language) return null;
  const name = resolveName(language);
  if (!LANGUAGES[name]) return null;
  const key = `${name}\n${code}`;
  if (cache.has(key)) return keep(key, cache.get(key)!);
  if (!hljs?.getLanguage(name)) return undefined;
  return keep(key, hljs.highlight(code, { language: name, ignoreIllegals: true }).value);
}

/** `code` as escaped HTML with highlight.js classes, or null for a language it doesn't know. */
export async function highlight(code: string, language: string): Promise<string | null> {
  const immediate = highlightSync(code, language);
  if (immediate !== undefined) return immediate;
  const name = resolveName(language);
  const load = LANGUAGES[name];
  if (!load) return null;
  hljs = await (ready ??= import("highlight.js/lib/core").then((module) => module.default));
  if (!hljs.getLanguage(name)) hljs.registerLanguage(name, (await load()).default);
  return keep(`${name}\n${code}`, hljs.highlight(code, { language: name, ignoreIllegals: true }).value);
}

/**
 * A code block's highlighted HTML and the part of `code` it covers (`prefix`): at once when its grammar is loaded and
 * the block is settled or short; otherwise a moment after it stops changing, the last colours kept over the
 * settled start of a block still streaming.
 */
export function useHighlight(code: string, language: string, live: boolean): { html: string | null; prefix: string } {
  const sync = useMemo(() => (!language ? null : !live || code.length <= 4000 ? highlightSync(code, language) : undefined), [code, language, live]);
  const [done, setDone] = useState<{ code: string; language: string; html: string | null } | null>(null);
  useEffect(() => {
    if (sync !== undefined) return;
    let active = true;
    const timer = setTimeout(() => {
      highlight(code, language).then(
        (html) => active && setDone({ code, language, html }),
        () => active && setDone({ code, language, html: null }),
      );
    }, live ? 120 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [code, language, live, sync]);
  if (sync !== undefined) return { html: sync, prefix: sync === null ? "" : code };
  if (done?.html && done.language === language && code.startsWith(done.code)) return { html: done.html, prefix: done.code };
  return { html: null, prefix: "" };
}
