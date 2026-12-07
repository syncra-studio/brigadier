// The mockup's offer, its own card on the rail [new flow, the picked mockup's card]: the kind as two tiles (From my app,
// keep its look; New direction, explore a new look), how many by − 3 +, the user's words, and a link or a screenshot
// they like in the drop zone under them. Start sends [kind, count, words]; Just build it, Skip's words; Reuse, the other
// session's mockup.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { ActionCard, ActionCardQuestion, actionButton, cardKey, DismissButton, forgetCards } from "../components/composer/decision-parts";
import { type Draft, isEmpty } from "../components/composer/draft";
import { type ComposerFieldHandle, ComposerField } from "../components/composer/field";
import { Link, Minus, Plus, X } from "../icons";
import { openChip } from "../session/commands";
import type { Runner } from "../session/composer";
import { dropTiles, useComposerFiles } from "../session/files";
import type { Given, PendingQuestion } from "../../../shared/cards";

/** The kinds' lines and their tiles' little pictures: the app's own look, or several new ones. */
const KIND_LOOK: Record<string, { line: string; tiles: string[] }> = {
  "From my app": { line: "Keep its look", tiles: ["bg-fill", "bg-fill", "bg-fill"] },
  "New direction": { line: "Explore a new look", tiles: ["bg-tile-sunflower", "bg-tile-ink", "bg-tile-mint"] },
};

/** Where the user is on an offer, kept by session and card id outside it, as a question card's is: Escape or a refused
 *  answer unmounts it, and coming back finds it as it was. Dropped once answered, or by `forgetOffers`. */
type Kept = { kind: string; count: number; typed: Draft["parts"]; links: string[]; link: string };
const keptOffers = new Map<string, Kept>();
/** Drops the session's kept offers no longer waiting. */
export const forgetOffers = (session: string, keep: ReadonlySet<string>) => forgetCards(keptOffers, session, keep);

/** A web address the user gave as a reference. */
const isLink = (text: string) => /^https?:\/\/\S+$|^[\w-]+(\.[\w-]+)+\/\S*$/i.test(text.trim());

export function MockupOffer({
  question,
  session,
  run,
  backend,
  images,
  onAnswer,
  onDismiss,
  error: refused = null,
  dismiss,
  footer,
}: {
  question: PendingQuestion & { offer: NonNullable<PendingQuestion["offer"]> };
  session: string;
  run: Runner;
  backend?: string;
  images?: boolean;
  onAnswer: (answers: Given[]) => Promise<void>;
  onDismiss: () => void;
  error?: string | null;
  dismiss?: () => void;
  /** Under it: the rail's other decisions, a step away. */
  footer?: ReactNode;
}) {
  const { offer } = question;
  const kinds = offer.kinds;
  const key = cardKey(session, question.id);
  const [kept] = useState(() => keptOffers.get(key));
  const [kind, setKind] = useState(kept?.kind ?? kinds.at(-1) ?? "");
  const [count, setCount] = useState(kept?.count ?? 3);
  const [typed, setTyped] = useState<Draft["parts"]>(kept?.typed ?? []);
  const [links, setLinks] = useState<string[]>(kept?.links ?? []);
  const [link, setLink] = useState(kept?.link ?? "");
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) keptOffers.set(key, { kind, count, typed, links, link });
  }, [key, kind, count, typed, links, link]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<ComposerFieldHandle>(null);
  const draftKey = `${key}\n2`;
  const files = useComposerFiles({ owner: session, draft: draftKey, run, field, backend, images, main: false });
  const min = Math.min(...offer.counts);
  const max = Math.max(...offer.counts);
  const waits = files.hold(typed);

  const send = (answers: Given[]) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void onAnswer(answers)
      .then(() => {
        answered.current = true;
        keptOffers.delete(key);
        dropTiles(draftKey);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };
  // Enter in the field too: not while a file still uploads, which Rust can't take yet.
  const start = () => {
    if (waits !== undefined) return;
    const kept = [...links, ...(isLink(link) ? [link.trim()] : [])];
    const parts: Draft["parts"] = kept.length ? [...typed, `${typed.length ? "\n" : ""}Like: ${kept.join(", ")}`] : typed;
    const words: Draft = { parts, attachmentIds: files.tiles() };
    send([kind, String(count), isEmpty(words) ? null : words]);
  };
  const addLink = () => {
    if (!isLink(link)) return;
    setLinks([...links, link.trim()]);
    setLink("");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !(event.target instanceof HTMLInputElement)) onDismiss();
  };
  // The new direction (its last kind) counts directions.
  const noun = kind === kinds.at(-1) ? "Directions" : "Variants";
  return (
    <ActionCard container="request" tabIndex={-1} aria-label="Want a mockup first?" data-action="question" onKeyDown={onKeyDown}>
      <ActionCardQuestion kind="Mockup">{question.title ?? "Want a mockup first?"}</ActionCardQuestion>
      <div className="flex flex-col gap-3 px-4 pt-1 pb-2 text-code">
        <div role="radiogroup" aria-label="Start from" className="grid grid-cols-2 gap-2">
          {kinds.map((each) => (
            <button
              key={each}
              type="button"
              role="radio"
              aria-checked={kind === each}
              disabled={busy}
              onClick={() => setKind(each)}
              className={cx("flex cursor-pointer flex-col items-start gap-1 rounded-surface border p-2.5 text-start focus-visible:focus-ring", kind === each ? "border-foreground bg-fill-subtle" : "border-border hover:bg-fill-subtle")}
            >
              <span aria-hidden className="flex gap-1">
                {(KIND_LOOK[each]?.tiles ?? []).map((tile, i) => (
                  <span key={i} className="flex h-6 w-10 flex-col gap-0.5 overflow-hidden rounded-sm border border-border bg-background p-0.5">
                    <span className={cx("h-1 w-4 rounded-capsule", tile)} />
                    <span className={cx("flex-1 rounded-sm", tile)} />
                  </span>
                ))}
              </span>
              <span className="font-medium">{each}</span>
              {KIND_LOOK[each] && <span className="text-toolbar-foreground">{KIND_LOOK[each].line}</span>}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-toolbar-foreground">{noun}</span>
          <span className="flex items-center gap-1 rounded-capsule bg-fill-subtle p-0.5">
            <TooltipIconButton tooltip="Fewer" size="icon-round-xs" disabled={busy || count <= min} onClick={() => setCount(count - 1)}>
              <Minus />
            </TooltipIconButton>
            <span className="w-4 text-center tabular-nums">{count}</span>
            <TooltipIconButton tooltip="More" size="icon-round-xs" disabled={busy || count >= max} onClick={() => setCount(count + 1)}>
              <Plus />
            </TooltipIconButton>
          </span>
        </div>
        <div className="rounded-control bg-fill-subtle p-2">
          <ComposerField
            ref={field}
            size="card"
            label="Your words"
            placeholder="In your words: what should it feel like?"
            initial={{ parts: kept?.typed ?? [], attachmentIds: [] }}
            attachments={files.attachments}
            onAttach={files.attach}
            onOpen={(chip, id) => openChip(session, chip, id)}
            onChange={setTyped}
            onSubmit={start}
            onEscape={onDismiss}
          />
        </div>
        <div className="flex min-h-12 flex-col gap-1.5 rounded-control border border-dashed border-border p-2" onDragOver={files.onDragOver} onDrop={files.onDrop}>
          {files.tilesRow}
          {links.length > 0 && (
            <span className="flex flex-wrap gap-1.5">
              {links.map((each) => (
                <span key={each} className="flex h-6 max-w-56 items-center gap-1.5 rounded-capsule bg-fill ps-2 pe-1.5 text-xs">
                  <Link className="size-icon-xs shrink-0 text-toolbar-foreground" />
                  <span className="min-w-0 truncate">{each}</span>
                  <button type="button" aria-label={`Remove ${each}`} className="cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => setLinks(links.filter((other) => other !== each))}>
                    <X className="size-icon-xs" />
                  </button>
                </span>
              ))}
            </span>
          )}
          <input
            aria-label="A link you like"
            value={link}
            disabled={busy}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addLink();
              }
            }}
            onBlur={addLink}
            placeholder={links.length || files.tiles().length ? "Drop or paste more" : "Drop a screenshot or paste a link you like"}
            className="bg-transparent text-code outline-none placeholder:text-toolbar-foreground"
          />
        </div>
      </div>
      <ErrorLine error={error ?? refused} className="px-4 pb-2" actions={dismiss && <DismissButton onClick={dismiss} />} />
      <div className="flex items-center justify-end gap-2 px-4 pt-1 pb-4">
        {offer.reuse && (
          <button type="button" className={cx(actionButton("outline"), "me-auto")} disabled={busy} onClick={() => send([offer.reuse, null, null])}>
            {offer.reuse}
          </button>
        )}
        <button type="button" className={actionButton("outline")} disabled={busy} onClick={() => send([offer.skip, null, null])}>
          Just build it
        </button>
        <button type="button" className={actionButton("primary", "font-medium")} disabled={busy || waits !== undefined} title={waits} onClick={start}>
          Start the mockup
        </button>
      </div>
      {footer}
    </ActionCard>
  );
}
