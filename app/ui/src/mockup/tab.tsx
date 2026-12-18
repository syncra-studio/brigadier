// Clean Preview tab for lightweight visual mockups (HTML or static images).
// One quiet header bar (title, All | A | B | C, Annotate, Build), full-bleed live preview
// respecting the mockup's own viewport, and numbered pin annotations sent straight to chat.
import { type SyntheticEvent, useEffect, useId, useState } from "react";

import {
  type Mockup,
  type MockupOption,
  mockupTarget,
  optionPicture,
  parseMockupTarget,
} from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../components/menu";
import { Check, ChevronDown, ImageSquare, Pencil, Warning, X } from "../icons";
import { MAC } from "../device/menus";
import { Grid } from "../icons/tab";
import { useDaemonStatus } from "../daemon";
import { intoQuestion } from "../components/composer/question-kept";
import { daemonRun } from "../session/composer";
import { openQuestion } from "../session/decisions";
import { base64 } from "../session/files";
import { sendMessage } from "../session/sent";
import { CHAT, openTab, selectTab, type Tab } from "../shell/tab-store";
import { pressOf } from "../shortcuts";
import { clearMockupPins, formatNotesMessage, type MockupPin, notePicture, updateMockupPins, useMockupPins } from "./notes";
import { PinLayer } from "./pins";
import { sendBuild } from "./card";
import { useMockupById, useSessionMockups } from "./store";

/** The size each viewport's saved picture is taken at; a live page is laid out at it too, so a pin stays on its element. */
const SIZES = { desktop: { width: 1280, height: 800 }, mobile: { width: 393, height: 852 } };

const FRAME = "rounded-surface border border-border bg-background shadow-mockup-control";
/** How often a live page showing asks again whether its server still answers. */
const RECHECK_MS = 5_000;

function listed(letters: readonly string[]): string {
  if (letters.length <= 1) return letters[0] ?? "";
  return `${letters.slice(0, -1).join(", ")} and ${letters.at(-1)}`;
}

async function sendNotesToChat(owner: string, mockup: Mockup, pins: readonly MockupPin[]): Promise<void> {
  const files: { id: string; name: string; mime: string }[] = [];
  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i]!;
    if (!pin.crop) continue;
    const aid = crypto.randomUUID();
    const name = notePicture(i + 1, pin.variant);
    try {
      const b64 = base64(await pin.crop.arrayBuffer());
      const reply = await daemonRun(["attach", owner, "add", aid, name, "--data", b64]);
      if (reply?.ok) files.push({ id: aid, name, mime: "image/png" });
    } catch {
      // Keep going: the text note still lands even if one crop fails to attach.
    }
  }
  const text = formatNotesMessage(mockup, pins);
  const attachmentIds = files.map((each) => each.id);
  // A question waiting takes them in its open question's field, for the user to send with the rest of its answers.
  const card = openQuestion(owner);
  if (card) {
    intoQuestion(owner, card.question, text, files);
    card.show();
  } else await sendMessage(daemonRun, owner, text, undefined, attachmentIds.length > 0 ? { parts: [text], attachmentIds } : undefined);
  clearMockupPins(mockup.id);
  selectTab(owner, CHAT);
}

/**
 * Whether a local preview's server still answers, asked before its page mounts so a dead one never shows Chromium's
 * error page, and again while it shows, so one that stops falls back to its picture. `stopped` stays on through a
 * retry, `checking` is that retry's or the first ask's. The session that made the mockup holds its record, not a fork
 * showing it.
 */
function useLivePreview(mockup: Mockup | null, option: MockupOption | null, active: boolean) {
  const { daemon } = useDaemonStatus();
  const [session, id] = [mockup?.session, mockup?.id];
  const letter = option?.kind === "url" ? option.key : null;
  const key = letter && `${id}:${letter}:${option?.url}`;
  const [probe, setProbe] = useState<{ key: string; state: "checking" | "live" | "snapshot" } | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  // Coming back to an option asks again.
  useEffect(() => () => setProbe(null), [key]);
  const asked = probe?.key === key ? probe : null;
  const showing = asked?.state === "live";
  useEffect(() => {
    if (!active || !key || !letter || !session || !id || !daemon) return;
    let current = true;
    const ask = () =>
      void daemonRun(["mockup", session, "alive", id, letter]).then((reply) => {
        // A lost connection says nothing about the server: reconnecting asks again.
        if (!current || reply.error === "disconnected") return;
        const state = reply.ok && reply.alive ? "live" : "snapshot";
        setProbe((was) => (was?.key === key && was.state === state ? was : { key, state }));
      });
    const again = showing ? setInterval(ask, RECHECK_MS) : (ask(), undefined);
    return () => {
      current = false;
      clearInterval(again);
    };
  }, [active, session, id, letter, key, retryTick, daemon, showing]);
  const state = key ? (asked?.state ?? "checking") : "live";
  return {
    state,
    stopped: Boolean(key && asked) && state !== "live",
    retry: () => {
      if (key) setProbe({ key, state: "checking" });
      setRetryTick((tick) => tick + 1);
    },
  };
}

export function MockupTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const parsed = parseMockupTarget(tab.target);
  const all = useSessionMockups(owner);
  const mockup = useMockupById(owner, parsed.id);
  const pins = useMockupPins(mockup?.id ?? "");
  const frame = useId();

  const [annotating, setAnnotating] = useState(false);
  const [sending, setSending] = useState(false);
  // Each saved picture's own shape, once loaded, by its address.
  const [ratios, setRatios] = useState<Readonly<Record<string, number>>>({});

  const singleOnly = mockup?.items.length === 1;
  const effective = (singleOnly ? mockup?.items[0]?.key : parsed.key) ?? "compare";
  const activeOption = effective === "compare" ? null : (mockup?.items.find((o) => o.key === effective) ?? mockup?.items[0] ?? null);
  const preview = useLivePreview(mockup, activeOption, active);

  useEffect(() => {
    if (!active) setAnnotating(false);
  }, [active]);

  // Escape leaves Annotate mode, after closing the open note; ⌘↩ sends waiting notes from anywhere in the active tab.
  useEffect(() => {
    if (!active || !mockup) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && annotating) {
        const note = document.querySelector("[data-slot=mockup-note]");
        if (note) note.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        else setAnnotating(false);
      }
      if (
        event.key === "Enter" &&
        (event.metaKey || event.ctrlKey) &&
        pins.length > 0 &&
        !sending &&
        !document.querySelector("[data-slot=mockup-note]")
      ) {
        event.preventDefault();
        setSending(true);
        void sendNotesToChat(owner, mockup, pins).finally(() => setSending(false));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, annotating, mockup, owner, pins, sending]);

  if (!mockup) {
    return (
      <EmptyState
        variant="centered"
        icon={ImageSquare}
        title="Mockup not found"
        detail="This mockup was removed or hasn’t been saved yet."
        className="flex-1 bg-mockup-stage p-6"
      />
    );
  }

  const isMobile = mockup.viewport === "mobile";
  const page = SIZES[isMobile ? "mobile" : "desktop"];
  const ratioOf = (picture?: string | null) => (picture && ratios[picture]) || page.width / page.height;
  const measure = (picture: string) => (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    if (naturalWidth && naturalHeight) setRatios((now) => ({ ...now, [picture]: naturalWidth / naturalHeight }));
  };

  const goTo = (id: string, key?: string) => {
    openTab(owner, "mockup", mockupTarget(id, key));
  };

  const build = (option: MockupOption) => {
    sendBuild(owner, mockup, option);
    selectTab(owner, CHAT);
  };

  const onPins = (change: (current: MockupPin[]) => MockupPin[]) => updateMockupPins(mockup.id, change);

  const sendAll = () => {
    if (pins.length === 0 || sending) return;
    setSending(true);
    setAnnotating(false);
    void sendNotesToChat(owner, mockup, pins).finally(() => setSending(false));
  };

  const activePicture = activeOption && optionPicture(activeOption);
  const snapshot = preview.state !== "live" && Boolean(activePicture);
  const live = preview.state === "live" && activeOption?.kind !== "image";
  const retryLive = (
    <Button size="xs" variant="outline" disabled={preview.state === "checking"} onClick={preview.retry}>
      {preview.state === "checking" ? "Checking…" : "Retry live"}
    </Button>
  );

  const letters = [...new Set(pins.map((pin) => pin.variant))];

  return (
    <section data-slot="mockup-tab" aria-label={`Mockup: ${mockup.title}`} className="relative flex min-h-0 flex-1 flex-col bg-mockup-stage">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-background px-4">
        {all.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="min-w-0 shrink" />}>
              <Grid className="size-icon-xs shrink-0 text-muted-foreground" />
              <span className="max-w-52 truncate font-medium">{mockup.title}</span>
              <ChevronDown className="size-icon-xs shrink-0 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {all.map((each) => (
                <DropdownMenuItem
                  key={each.id}
                  onClick={() => goTo(each.id, each.items.length === 1 ? each.items[0]!.key : undefined)}
                >
                  <span className="flex-1 truncate">{each.title}</span>
                  {each.id === mockup.id && <Check className="size-icon-xs" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-foreground">
            <Grid className="size-icon-xs shrink-0 text-muted-foreground" />
            <span className="max-w-52 truncate">{mockup.title}</span>
          </span>
        )}

        {!singleOnly && (
          <div role="tablist" aria-label="Mockup options" className="flex shrink-0 items-center gap-0.5 rounded-capsule bg-fill-subtle p-0.5">
            <Button
              size="xs"
              variant={effective === "compare" ? "soft" : "ghost"}
              onClick={() => goTo(mockup.id)}
            >
              All
            </Button>
            {mockup.items.map((option) => (
              <Button
                key={option.key}
                size="xs"
                title={option.name}
                variant={effective === option.key ? "soft" : "ghost"}
                onClick={() => goTo(mockup.id, option.key)}
              >
                {option.key}
              </Button>
            ))}
          </div>
        )}

        <span className="flex-1" />

        {activeOption?.warnings && activeOption.warnings.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={activeOption.warnings.length === 1 ? "1 warning" : `${activeOption.warnings.length} warnings`}
              render={<Button variant="ghost" size="xs" className="shrink-0" />}
            >
              <Warning className="size-icon-xs text-warning" />
              {activeOption.warnings.length}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-96 max-w-available">
              <DropdownMenuLabel variant="heading">Warnings from this preview</DropdownMenuLabel>
              <ul className="flex flex-col gap-2 px-2 pb-1.5 text-xs text-foreground select-text">
                {activeOption.warnings.map((warning, index) => (
                  <li key={index} className="whitespace-pre-wrap wrap-anywhere">{warning}</li>
                ))}
              </ul>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <Button
          size="xs"
          variant={annotating ? "soft" : "outline"}
          aria-pressed={annotating}
          className="shrink-0"
          onClick={() => setAnnotating((on) => !on)}
        >
          <Pencil className="size-icon-xs" />
          Annotate
        </Button>

        {activeOption && (
          <Button size="xs" className="shrink-0" onClick={() => build(activeOption)}>
            <Check className="size-icon-xs" />
            {singleOnly ? "Build this" : `Build ${activeOption.key}`}
          </Button>
        )}
      </header>

      {preview.stopped && activePicture && (
        <div role="status" className="flex shrink-0 items-center justify-center gap-2 border-b border-border bg-popover px-4 py-1.5 text-xs text-muted-foreground">
          Preview server stopped · Saved snapshot
          {retryLive}
        </div>
      )}

      {!activeOption ? (
        <div className="@container min-h-0 flex-1 overflow-y-auto p-6 pb-20">
          <div
            className={cx(
              "mx-auto grid max-w-7xl gap-4",
              mockup.items.length === 2 ? "grid-cols-1 @reading:grid-cols-2" : "grid-cols-1 @reading:grid-cols-2 @settings:grid-cols-3",
            )}
          >
            {mockup.items.map((option) => {
              const picture = optionPicture(option);
              return (
                <article
                  key={option.key}
                  className="flex min-w-0 flex-col gap-3 rounded-surface border border-border bg-background p-3"
                >
                  <div
                    className={cx(
                      "relative block w-full rounded-control border border-border",
                      isMobile ? "device-pips aspect-9/16 max-h-96 bg-fill-subtle" : "aspect-16/10 bg-mockup-shot",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => !annotating && goTo(mockup.id, option.key)}
                      className="block size-full cursor-pointer overflow-hidden rounded-control focus-visible:focus-ring"
                    >
                      {picture ? (
                        <img
                          src={picture}
                          alt={`${option.key} · ${option.name}`}
                          draggable={false}
                          onLoad={measure(picture)}
                          className={cx("size-full select-none", isMobile ? "object-contain" : "object-cover object-top")}
                        />
                      ) : (
                        <span className="flex size-full flex-col items-center justify-center gap-1.5 text-xs text-muted-foreground">
                          <ImageSquare className="size-icon-md" />
                          <span>Click to open live preview</span>
                        </span>
                      )}
                    </button>
                    <span className="pointer-events-none absolute start-2 top-2 flex items-center gap-1 rounded-capsule bg-popover px-2 py-0.5 text-xs font-medium text-foreground shadow-mockup-control">
                      <span>{option.key}</span>
                      {option.recommended && <span className="text-muted-foreground">· Recommended</span>}
                    </span>
                    {/* On the phone picture's own box, not the space beside it. */}
                    <div
                      data-ratio={ratioOf(picture)}
                      className={isMobile ? "pointer-events-none device-point-plane absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" : "contents"}
                    >
                      <PinLayer
                        variant={option.key}
                        picture={picture}
                        pins={pins}
                        annotating={annotating}
                        onPins={onPins}
                      />
                    </div>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="truncate text-sm font-medium text-foreground">{option.name}</h3>
                    {option.why && <p className="text-xs text-muted-foreground">{option.why}</p>}
                  </div>
                  <div className="mt-auto flex items-center gap-2 pt-1">
                    <Button size="xs" variant="outline" onClick={() => goTo(mockup.id, option.key)}>
                      Open
                    </Button>
                    <Button size="xs" onClick={() => build(option)}>
                      <Check className="size-icon-xs" />
                      Build {option.key}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ) : preview.stopped && !activePicture ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-6">
          <EmptyState
            variant="centered"
            icon={ImageSquare}
            title="Preview server stopped"
            detail="Start the preview server again to view this live option."
          />
          {retryLive}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 pb-20">
          <div
            className={cx(
              "relative flex min-h-0",
              activeOption.kind !== "image"
                ? isMobile
                  ? "h-full w-full max-w-100"
                  : "size-full"
                : "max-h-full max-w-full",
              snapshot || live ? "device-pips items-center justify-center" : cx("overflow-hidden", FRAME),
            )}
          >
            {/* A live page's box and its snapshot's are the picture's own, so its pins and crops stay on it and the frame hugs it; a note may reach past it. */}
            <div data-ratio={ratioOf(snapshot ? activePicture : null)} className={snapshot || live ? cx("device-point-plane relative box-content shrink-0", FRAME) : "contents"}>
              {preview.state !== "live" ? (
                activePicture ? (
                  <img
                    src={activePicture}
                    alt={`${activeOption.key} · ${activeOption.name}`}
                    draggable={false}
                    onLoad={measure(activePicture)}
                    className="size-full rounded-surface object-contain select-none"
                  />
                ) : (
                  <span role="status" className="m-auto text-xs text-muted-foreground">
                    Loading preview…
                  </span>
                )
              ) : live ? (
                <div className="absolute inset-0 overflow-hidden rounded-surface">
                  <iframe
                    key={activeOption.url}
                    name={frame + activeOption.url}
                    src={activeOption.url}
                    title={`${activeOption.key} · ${activeOption.name}`}
                    sandbox={activeOption.kind === "url" ? "allow-scripts allow-forms allow-same-origin" : "allow-scripts allow-forms"}
                    data-width={page.width}
                    data-height={page.height}
                    className="mockup-page absolute top-0 left-0 border-0 bg-background"
                  />
                </div>
              ) : (
                <img
                  src={activeOption.url}
                  alt={`${activeOption.key} · ${activeOption.name}`}
                  draggable={false}
                  className="max-h-full max-w-full object-contain select-none"
                />
              )}
              <PinLayer
                variant={activeOption.key}
                picture={activePicture}
                live={live && active ? { name: frame + activeOption.url, width: page.width } : null}
                pins={pins}
                annotating={annotating}
                onPins={onPins}
              />
            </div>
          </div>
        </div>
      )}

      {pins.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center">
          <div
            data-slot="mockup-bar"
            className="pointer-events-auto flex items-center gap-1 rounded-capsule bg-popover p-1 ps-3 text-sm shadow-mockup-control"
          >
            <span className="pe-1.5 text-xs text-muted-foreground">
              {pins.length} {pins.length === 1 ? "note" : "notes"} on {listed(letters)}
            </span>
            <Button size="xs" disabled={sending} onClick={sendAll}>
              {sending ? "Sending…" : "Send notes"}
              {!sending && <Kbd variant="chip">{MAC ? "⌘↩" : pressOf("CmdOrCtrl+Enter")}</Kbd>}
            </Button>
            <TooltipIconButton
              tooltip="Discard notes"
              size="icon-round"
              disabled={sending}
              onClick={() => clearMockupPins(mockup.id)}
            >
              <X />
            </TooltipIconButton>
          </div>
        </div>
      )}
    </section>
  );
}
