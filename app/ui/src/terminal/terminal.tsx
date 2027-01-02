import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "react";

import { ANSI, TERMINAL_WORDS, terminalStream } from "../../../shared/terminal";
import { openLink, swapped } from "../browser/links";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { Dock } from "../icons";
import { own } from "../shell/tab-store";
import { useSide } from "../sidebar/look";
import { matches } from "../shortcuts";
import { ask, termHandlers, useDaemonStatus, useResting } from "../daemon";

/** The pane's states: the stream loading, the run not started yet, live, ended, failed. */
type State = { is: "loading" | "closed" | "live" | "exited" } | { is: "error"; message: string };

/** The line at the top of each terminal left scrolled up, by its id: its replay stops there again. */
const scrolledTo = new Map<string, number>();

/** The terminal in the theme's colours, the old app's tokens, on the ground under it: a tab's tinted page. */
function theme(): ITheme {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(`--color-${name}`).trim();
  const colors = Object.fromEntries(
    ANSI.map((each) => each.slice("ansi-".length)).flatMap((name) => [
      [name, token(`ansi-${name}`)],
      [`bright${name[0].toUpperCase()}${name.slice(1)}`, token(`ansi-bright-${name}`)],
    ]),
  );
  const [background, ground, foreground, scrim] = ["terminal-background", "background", "terminal-foreground", "scrim"].map(token);
  return { ...colors, background, foreground, cursor: foreground, cursorAccent: ground, selectionBackground: scrim };
}

/**
 * A terminal on its own host: a setup run's output (core::SETUP: an install, update or sign-in) under its line's Show
 * output [D45, D29], or a terminal tab's shell (core::TERM) [D315]. The screen is the host's log replayed, so it comes
 * back the same after the app or daemon restarts [D60]. Keys and sizes go to the host, named by the run's spawn id, so
 * a stale one is refused. `ended`: its host is gone with no exit logged (the Mac restarted); `onRestart` offers a new
 * one once it ends; `onGone`: its folder went (a sweep took it); `active`: it may take the keyboard.
 */
export function TerminalPane({ id, ended, onRestart, restarting = false, onGone, active = true }: { id: string; ended?: boolean; onRestart?: () => void; restarting?: boolean; onGone?: () => void; active?: boolean }) {
  const { daemon } = useDaemonStatus();
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<{ xterm: Terminal; fit: FitAddon; spawn?: number }>(null);
  const [state, setState] = useState<State>({ is: "loading" });
  const live = state.is === "live" && Boolean(daemon);

  // One xterm per session, kept while the daemon reconnects so the screen never blanks.
  useEffect(() => {
    const element = host.current!;
    const style = getComputedStyle(element);
    const xterm = new Terminal({
      fontFamily: style.fontFamily,
      fontSize: Number.parseFloat(style.fontSize),
      lineHeight: 1.2,
      theme: theme(),
      // Its see-through ground keeps the page's tint.
      allowTransparency: true,
      cursorStyle: "bar",
      cursorBlink: true,
      scrollback: 5000,
      // OSC 8 links.
      linkHandler: { activate: (event, uri) => openLink(uri, { swap: swapped(event) }) },
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);
    xterm.open(element);
    term.current = { xterm, fit };
    const mac = window.brigadier?.platform === "darwin";
    // Keep Ctrl+C available to the shell on Linux and Windows.
    xterm.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const copy = mac ? event.metaKey && event.key === "c" : event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && layoutC(event);
      if (copy) {
        if (xterm.hasSelection()) {
          void navigator.clipboard.writeText(xterm.getSelection());
          return false;
        }
        return mac;
      }
      if (mac && event.metaKey && event.key === "k" && !event.shiftKey && !event.altKey && !event.ctrlKey) {
        // The clear is all it does here: the search it opens elsewhere never hears it.
        event.preventDefault();
        event.stopPropagation();
        xterm.clear();
        return false;
      }
      // xterm sends ⌃3 to ⌃8, ⌃W, and Alt with an arrow or C, to the shell: they show a space, close the tab or copy, as everywhere.
      if (["close", "show-space", "previous-space", "next-space", "copy-current"].some((id) => matches(event, id))) return false;
      return true;
    });
    const keys = xterm.onData((bytes) => {
      const t = term.current;
      if (t?.spawn !== undefined) ask({ op: "keys", session: id, spawn: t.spawn, bytes });
    });
    return () => {
      const { viewportY, baseY } = xterm.buffer.active;
      if (viewportY < baseY) scrolledTo.set(id, viewportY);
      keys.dispose();
      xterm.dispose();
      term.current = null;
    };
  }, [id]);

  const side = useSide();
  useEffect(() => {
    if (term.current) term.current.xterm.options.theme = theme();
  }, [side]);

  // The stream: the last terminal replayed from its start, then followed. Asked again on reconnect.
  useEffect(() => {
    const t = term.current;
    if (!t || !daemon) return;
    // The size the pane offers once the stream settles; the host logs it, and it comes back.
    let settle = 0;
    let place = scrolledTo.get(id);
    scrolledTo.delete(id);
    const offerSize = () => {
      clearTimeout(settle);
      settle = window.setTimeout(() => {
        const size = t.fit.proposeDimensions();
        if (!size || t.spawn === undefined || (size.cols === t.xterm.cols && size.rows === t.xterm.rows)) return;
        ask({ op: "resize", session: id, spawn: t.spawn, cols: size.cols, rows: size.rows });
      }, 150);
    };
    const stream = terminalStream(t.xterm, {
      watch: () => ask({ op: "terminal", session: id }, opened),
      ack: (bytes) => ask({ op: "term_ack", term: id, bytes }),
      error: ({ error }) => {
        if (error === "not_found" && onGone) return onGone();
        setState({ is: "error", message: error === "not_found" ? TERMINAL_WORDS.gone : error });
      },
      start: (spawn) => {
        t.spawn = spawn;
        setState({ is: "live" });
        offerSize();
      },
      resized: offerSize,
      exited: () => {
        t.spawn = undefined;
        setState({ is: "exited" });
      },
      drawn: () => {
        if (place === undefined || t.xterm.buffer.active.baseY < place) return;
        t.xterm.scrollToLine(place);
        place = undefined;
      },
    });
    termHandlers.add(stream.take);
    function opened(reply: Record<string, any>) {
      if (!reply.ok && reply.error === "not_found" && onGone) return onGone();
      if (!reply.ok) return setState({ is: "error", message: reply.error });
      if (!reply.found) setState({ is: "closed" });
    }
    stream.open();
    const observer = new ResizeObserver(offerSize);
    observer.observe(host.current!);
    return () => {
      clearTimeout(settle);
      observer.disconnect();
      termHandlers.delete(stream.take);
      ask({ op: "terminal", session: id, stop: true });
    };
  }, [id, daemon]);

  const resting = useResting();
  useEffect(() => {
    if (term.current) term.current.xterm.options.disableStdin = !live;
    if (live && active && !resting) term.current?.xterm.focus();
  }, [live, active, resting]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={`relative min-h-0 flex-1 overflow-hidden ${daemon ? "" : "opacity-disabled"}`}>
        <div ref={host} className="absolute inset-x-0 inset-y-2 px-3 font-mono text-xs" />
        {(state.is === "closed" || state.is === "error") && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 ground-fill text-sm">
            {state.is === "closed" && <p className="text-muted-foreground">{TERMINAL_WORDS.starting}</p>}
            {state.is === "error" && <p className="text-destructive">{state.message}</p>}
          </div>
        )}
        {/* It keeps its last screen: that is the sign-in's result. */}
        {(state.is === "exited" || (ended && state.is === "live")) && (
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-3 border-t border-divider ground-fill py-2 text-sm">
            <span className="text-muted-foreground">{TERMINAL_WORDS.ended}</span>
            {onRestart && (
              <Button size="xs" variant="ghost" disabled={restarting} onClick={onRestart}>
                {restarting ? "Restarting…" : TERMINAL_WORDS.restart}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * A terminal tab: its shell, started once in its session's folder (Home's: its project's, or the home folder), then shown
 * live; one that ended offers Restart [D315, D320]. Its id is its tab's, kept when a draft's tabs become its session's.
 */
/** What a terminal tab types into its new shell once it starts, by tab id: Open in terminal's command [D316]. */
export const typeIn = new Map<string, string>();

export function TerminalTab({ owner, tab, active }: { owner: string; tab: string; active: boolean }) {
  const { daemon } = useDaemonStatus();
  const [run, setRun] = useState<{ live: boolean; n: number } | { error: string }>();
  const [restarting, setRestarting] = useState(false);
  const key = own(owner);
  const start = useCallback(
    (again: boolean) => {
      if (again) setRestarting(true);
      ask({ op: "run", args: ["terminal", key, again ? "restart" : "start", tab, ...(typeIn.has(tab) ? ["--run", typeIn.get(tab)!] : [])] }, (reply) => {
        if (again) setRestarting(false);
        typeIn.delete(tab);
        setRun((was) => (reply.ok ? { live: Boolean(reply.live), n: (was && "n" in was ? was.n : 0) + 1 } : { error: String(reply.error ?? "The shell didn't start") }));
      });
    },
    [key, tab],
  );
  const failed = Boolean(run && "error" in run);
  // Again each time it comes to the front after a refusal: its session may be restored since.
  useEffect(() => {
    if (daemon && (active || !failed)) start(false);
  }, [daemon, start, active && failed]);
  if (run && "error" in run) return <EmptyState variant="centered" icon={Dock} title="Terminal" detail={run.error} className="m-auto" />;
  if (!run) return <section className="flex-1" />;
  // Started again once its shell was swept (archived, then restored): a new pane on the new shell.
  return <TerminalPane key={run.n} id={`term-${tab}`} ended={!run.live} restarting={restarting} onRestart={() => start(true)} onGone={() => start(false)} active={active} />;
}

// The layout's C, so Dvorak works; the physical key only where the layout has no Latin letters.
function layoutC(event: KeyboardEvent) {
  return /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() === "c" : event.code === "KeyC";
}
