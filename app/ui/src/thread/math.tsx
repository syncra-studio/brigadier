import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { displaySource } from "../../../shared/math";
import { cx } from "../components/cx";

type Katex = typeof import("katex").default;
// Its script, style and fonts, loaded with the first formula a reply has; the next ones draw at once.
let katex: Katex | null = null;
const style = new CSSStyleSheet();
let loading: Promise<unknown> | undefined;
const load = () =>
  (loading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css?inline"), import("katex/dist/katex.min.css")]).then(
    ([it, css]) => {
      // The space around one is ours (.formula).
      style.replaceSync(`${css.default}.katex-display{margin:0}`);
      katex = it.default;
    },
    () => void (loading = undefined),
  ));

/** What KaTeX draws of the model's TeX, which can link, load and run nothing; null for one it can't read. */
function drawn(tex: string, display: boolean): string | null {
  try {
    return katex?.renderToString(tex, { displayMode: display, throwOnError: true, strict: "ignore", trust: false, maxSize: 20 }) ?? null;
  } catch {
    return null;
  }
}

/** The drawing in a root of its own, so its many parts are in no selection, copy or quote. The page's own style still brings its fonts, which a root can't. */
function Drawing({ html }: { html: string }) {
  const at = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = at.current!.shadowRoot ?? at.current!.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [style];
    root.innerHTML = html;
  }, [html]);
  return <span ref={at} />;
}

/**
 * A formula, drawn; its plain source until its package is in, or when it can't be drawn. Its source lies unseen over
 * the drawing, so a selection, however it's copied or quoted, has the formula as it was written.
 */
export function Formula({ tex, source, display = false }: { tex: string; source?: string; display?: boolean }) {
  const [, setLoaded] = useState(!!katex);
  useEffect(() => {
    if (!katex) void load().then(() => setLoaded(true));
  }, []);
  const written = source ?? displaySource(tex);
  const html = drawn(tex, display);
  const formula =
    html === null ? (
      <code className={cx(display && "whitespace-pre-wrap")}>{written}</code>
    ) : (
      <span className={cx("relative", display ? "block w-max min-w-full" : "inline-block")}>
        <Drawing html={html} />
        <span aria-hidden className="absolute inset-0 overflow-clip whitespace-pre opacity-0 select-all">
          {written}
        </span>
      </span>
    );
  return display ? <div className="formula">{formula}</div> : formula;
}

/** A display formula still being written, in the room a short one takes. */
export function FormulaComing() {
  return (
    <div className="formula">
      <span className="shimmer text-sm">Writing the formula</span>
    </div>
  );
}
