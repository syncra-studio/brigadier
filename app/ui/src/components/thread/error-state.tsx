import { Component, type ErrorInfo, type ReactNode, useState } from "react";

import { ChevronRight } from "../../icons";
import { CopyButton } from "../copy-button";
import { cx } from "../cx";
import { ErrorLine } from "../error-line";

/**
 * Something that failed, said calmly as the old app did: one red line, Try again where it can be tried again, and
 * Details › opening the error's own words with Copy (D87, D490). It wraps rather than cutting the words.
 */
export function ErrorState({ summary, details, onRetry, action }: { summary: string; details?: string | null; onRetry?: () => void; action?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const text = details?.trim() ?? "";
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2.5 text-sm leading-5.25">
        <ErrorLine size="sm" error={summary} />
        {onRetry && <ErrorAction onClick={onRetry}>Try again</ErrorAction>}
        {action}
        {text && (
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex cursor-pointer items-center gap-1 rounded-control text-muted-foreground hover:text-foreground focus-visible:focus-ring">
            Details
            <ChevronRight className={cx("size-icon-xs chevron-motion", open && "rotate-90")} />
          </button>
        )}
      </div>
      {text && open && (
        <div className="flex items-start gap-1">
          <pre className="max-h-60 min-w-0 flex-1 overflow-y-auto font-mono text-xs whitespace-pre-wrap wrap-anywhere text-live-text-quiet">{text}</pre>
          <CopyButton text={text} tooltip="Copy error" />
        </div>
      )}
    </div>
  );
}

/** A link-blue action on an error's line. */
export function ErrorAction({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="cursor-pointer rounded-control text-link hover:text-link-hover focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled">
      {children}
    </button>
  );
}

const synthetic = new WeakSet<Error>();
const IDENT = /^[A-Za-z_$][\w$.:-]{0,40}$/;

const stripUrl = (text: string) => text.replace(/([a-z]+:\/\/[^\s)?#:]+(?::\d+)?\/[^\s)?#]+)[?#][^\s):]*((?::\d+)*)/gi, "$1$2");

/** One line for `app.log` (main's `crashes.ts`), with stacks and component names only: never the user's own words or paths. */
function drawLog(error: Error, componentStack?: string | null): string {
  const name = /^[\w$]{1,40}$/.test(error.name) ? error.name : "Error";
  const msg = synthetic.has(error)
    ? ""
    : stripUrl(error.message.split("\n")[0] ?? "")
        .replace(/(?:\/(?:Users|home|private|var|tmp)\/|[A-Za-z]:\\)[^\n"|)]*/g, "<path>")
        .replace(/(["'`])([^]*?)\1|“([^”]*)”/g, (m, q: string | undefined, a: string | undefined, b: string | undefined) =>
          IDENT.test((a ?? b ?? "").trim()) ? m : `${q ?? '"'}…${q ?? '"'}`,
        )
        .slice(0, 200);
  const frames = (error.stack ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .slice(0, 6)
    .map(stripUrl)
    .join(" <- ");
  const where = (componentStack ?? "")
    .split("\n")
    .map((line) => /^\s*at\s+([^\s(]+)/.exec(line)?.[1])
    .filter(Boolean)
    .slice(0, 10)
    .join(" < ");
  return [`Couldn't draw: ${name}${msg ? `: ${msg}` : ""}`, frames, where && `in ${where}`].filter(Boolean).join(" | ");
}

/**
 * What it wraps, or the error line in its place when drawing it throws: the rest stays. Try again only draws it
 * afresh, it never reruns anything (D490). `instead` draws something else there.
 */
export class DrawBoundary extends Component<{ summary: string; className?: string; instead?: (retry: () => void) => ReactNode; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(cause: unknown) {
    if (cause instanceof Error) return { error: cause };
    const error = new Error(String(cause));
    synthetic.add(error);
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(drawLog(error, info.componentStack));
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const retry = () => this.setState({ error: null });
    if (this.props.instead) return this.props.instead(retry);
    return (
      <div className={this.props.className}>
        <ErrorState summary={this.props.summary} details={error.stack ?? error.message} onRetry={retry} />
      </div>
    );
  }
}
