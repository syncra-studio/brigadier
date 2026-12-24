import { Button as BaseButton } from "@base-ui/react/button";
import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useRef, useState } from "react";

import { ArrowCurvedRight, ArrowUp, ChevronUpDown, DotsHorizontal, EditPencil, Play, QueueGlyph, Trash } from "../../icons";
import { Terminal } from "../../icons/thread";
import { Button } from "../button";
import { cx } from "../cx";
import { grab } from "../grab";
import { ErrorLine } from "../error-line";
import { TooltipIconButton } from "../icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../menu";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import { UserBubble } from "../thread/message";
import { SentAttachments } from "./attachments";
import { type Draft, plainText } from "./draft";
import { FromPeer } from "../../peers/message";
import { useSentTiles } from "../../session/files";
import { openAttachment } from "../../shell/tab-store";
import { ToWorker } from "../../workers/to-chip";
import { RailItem } from "./rail";

import { preview, pushOf, type QueuedMessage, useHeldOrder } from "../../../../shared/session/queued";
import { attached, QUEUE_WORDS } from "../../../../shared/session/composer";

/**
 * The queue card on the rail: what waits for the running turn, one row each in sending order (glyph, text,
 * Steer, Delete, ⋯), dragged by the grip that takes the glyph's place on hover. After an interrupt it pauses
 * until resumed. Every action goes to Rust; the row shows it at once and settles by id.
 */
export function QueueCard({
  owner,
  items,
  paused = false,
  resuming = false,
  steer = false,
  now = false,
  canEdit,
  error,
  onResume,
  onSteer,
  onRemove,
  onEdit,
  onToSession,
  onMove,
  onAddAgain,
}: {
  /** The session it waits in, which keeps its files. */
  owner: string;
  items: readonly QueuedMessage[];
  paused?: boolean;
  /** Resume was asked and hasn't settled: its button waits. */
  resuming?: boolean;
  /** The agent can steer a running turn (offers Steer). */
  steer?: boolean;
  /** Pushing starts a turn and no `!` command runs: a waiting row offers Send now, paused or not (`pushes`). */
  now?: boolean;
  /** Edit message pulls a message back into the field, so only into an empty one. */
  canEdit: boolean;
  /** An action that failed. */
  error?: string | null;
  onResume: () => void;
  onSteer: (id: string) => void;
  onRemove: (id: string) => void;
  onEdit: (id: string) => void;
  /** A message for a worker that ended goes to the session instead [D96]. */
  onToSession: (id: string) => void;
  /** Moves it to `to` among the rows as shown (`shown`, a move before maybe still on its way); settles when Rust has it. */
  onMove: (id: string, to: number, shown: readonly QueuedMessage[]) => Promise<unknown> | void;
  /** A message not added goes again under its id. */
  onAddAgain?: (id: string) => void;
}) {
  const { shown, move } = useHeldOrder(items, onMove);
  if (items.length === 0) return null;
  const movable = (each: QueuedMessage) => !each.fixed && !each.answer && !["local", "uncertain", "unadded", "delivered"].includes(each.state);
  const movableCount = shown.filter(movable).length;
  return (
    <RailItem label={QUEUE_WORDS.label}>
      {paused && (
        <div className="flex min-h-control-md items-center gap-2 px-3 text-sm text-muted-foreground">
          <span className="size-2 shrink-0 rounded-capsule bg-warning" />
          <span className="min-w-0 flex-1 truncate">{QUEUE_WORDS.paused}</span>
          <Button size="xs" variant="ghost" disabled={resuming} onClick={onResume}>
            <Play />
            Resume
          </Button>
        </div>
      )}
      <DragDropProvider
        onDragStart={() => grab(true)}
        onDragEnd={({ operation, canceled }) => {
          grab(false);
          const { source } = operation;
          // A press focuses the grip, which keeps it up; let it go unless the keyboard put focus there.
          const grip = document.activeElement;
          if (grip instanceof HTMLElement && grip.closest("[data-slot=queue-item]") && !grip.matches(":focus-visible")) grip.blur();
          if (!canceled && isSortable(source) && source.index !== source.initialIndex) move(String(source.id), source.index);
        }}
      >
        <ol aria-label={QUEUE_WORDS.list} className="flex max-h-queue-max flex-col overflow-y-auto p-1">
          {shown.map((item, index) => (
            <QueueRow
              key={item.id}
              owner={owner}
              item={item}
              index={index}
              draggable={movableCount > 1 && movable(item)}
              canMove={(to) => to >= 0 && to < shown.length && movable(shown[to]!)}
              steer={steer}
              now={now}
              canEdit={canEdit}
              onSteer={onSteer}
              onRemove={onRemove}
              onEdit={onEdit}
              onToSession={onToSession}
              onMove={move}
              onAddAgain={onAddAgain}
            />
          ))}
        </ol>
      </DragDropProvider>
      <ErrorLine error={error} className="px-3 pb-1" />
    </RailItem>
  );
}

const ROW = "group/queue-item flex min-h-control-md items-center gap-2 rounded-control ps-1.5 pe-1 text-sm";

/** The row's words, then what rides with them; with no words, only that. The message comes first: short of room, what follows gives way. A press shows it whole. */
function Words({ owner, id, draft, shell }: { owner: string; id: string; draft: Draft; shell?: boolean }) {
  const text = preview(draft);
  const files = attached(draft);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Popover>
      <PopoverTrigger ref={trigger} title={QUEUE_WORDS.read} className={cx("min-w-0 flex-auto cursor-pointer truncate rounded-control text-start focus-visible:focus-ring", shell && "font-mono text-code")}>
        {text ? (
          <>
            {text}
            {files && <span className="text-muted-foreground"> · {files}</span>}
          </>
        ) : (
          <span className="text-muted-foreground">{files}</span>
        )}
      </PopoverTrigger>
      <PopoverContent side="top" anchor={() => trigger.current?.closest("[data-slot=queue-item]") ?? null} aria-label={QUEUE_WORDS.whole} padded={false} className="max-h-available w-anchor overflow-y-auto p-2">
        <Whole owner={owner} id={id} draft={draft} shell={shell} />
      </PopoverContent>
    </Popover>
  );
}

/** A queued message as it will show once sent, uncut, with its pictures and files. */
function Whole({ owner, id, draft, shell }: { owner: string; id: string; draft: Draft; shell?: boolean }) {
  const files = useSentTiles(owner, draft.attachmentIds);
  const text = plainText(draft.parts);
  return (
    <UserBubble
      whole
      keep={`queued:${id}`}
      text={shell ? `\`\`\`sh\n${text}\n\`\`\`` : text}
      copy={text}
      owner={owner}
      parts={draft.parts}
      files={files.length > 0 && <SentAttachments start files={files} onOpen={(file) => openAttachment(owner, file.id, file.name)} />}
    />
  );
}

/** One queued message: glyph (the drag grip on hover), its words, Steer, Delete and ⋯. */
function QueueRow({
  owner,
  item,
  index,
  draggable,
  canMove,
  steer,
  now,
  canEdit,
  onSteer,
  onRemove,
  onEdit,
  onToSession,
  onMove,
  onAddAgain,
}: {
  owner: string;
  item: QueuedMessage;
  index: number;
  draggable: boolean;
  /** Whether moving to `to` stays among movable rows (never ahead of inbox/handed rows). */
  canMove: (to: number) => boolean;
  steer: boolean;
  now: boolean;
  canEdit: boolean;
  onSteer: (id: string) => void;
  onRemove: (id: string) => void;
  onEdit: (id: string) => void;
  onToSession: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onAddAgain?: (id: string) => void;
}) {
  const local = item.state === "local";
  const unadded = item.state === "unadded";
  const lost = unadded || item.state === "uncertain";
  const push = pushOf(item, steer, now, lost);
  const { ref, handleRef, isDragging, isDropping } = useSortable({ id: item.id, index, disabled: !draggable });
  // Grabbed, the grip stays up until the drop or Esc has settled, wherever the pointer goes (D127).
  const grabbed = isDragging || isDropping;
  // It fades in once: a row moved in the DOM (a reorder) would otherwise replay it.
  const [entered, setEntered] = useState(false);
  const glyph = cx("size-icon-sm", grabbed ? "invisible" : draggable && "group-hover/queue-item:invisible group-focus-within/queue-item:invisible");
  return (
    <li
      ref={ref}
      data-slot="queue-item"
      onAnimationEnd={(event) => event.target === event.currentTarget && setEntered(true)}
      className={cx(
        ROW,
        !entered && "motion-safe:animate-fade-in",
        isDragging && "bg-fill-hover",
        item.note === "handed" && "opacity-disabled",
      )}
    >
      <span className="relative flex size-control-xs shrink-0 items-center justify-center text-queue-glyph">
        {item.shell ? <Terminal role="img" aria-hidden={undefined} aria-label="Shell command" className={glyph} /> : <QueueGlyph className={glyph} />}
        {/* Always mounted: with no handle dnd-kit makes the whole row a disabled button, so its Steer, Delete and ⋯ read disabled. */}
        <span
          className={cx(
            "absolute inset-0",
            draggable ? "flex" : "hidden",
            grabbed ? "opacity-100" : "opacity-0 group-hover/queue-item:opacity-100 group-focus-within/queue-item:opacity-100",
          )}
        >
          <BaseButton
            aria-label="Drag to reorder"
            title="Drag to reorder"
            className={cx(
              "flex size-full cursor-grab touch-none items-center justify-center rounded-control transition-all hover:bg-fill hover:text-foreground focus-visible:focus-ring",
              grabbed && "bg-fill text-foreground",
            )}
            ref={handleRef}
            onKeyDown={(event) => {
              // ↑/↓ move it one step; Space starts the library's keyboard drag, which owns the arrows meanwhile.
              const to = index + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
              if (isDragging || to === index || !canMove(to)) return;
              event.preventDefault();
              onMove(item.id, to);
              // Moving the row takes focus from it; give it back so ↑/↓ keep going.
              const grip = event.currentTarget;
              requestAnimationFrame(() => grip.focus());
            }}
          >
            <ChevronUpDown className="size-icon-sm" />
          </BaseButton>
        </span>
      </span>
      <Words owner={owner} id={item.id} draft={item.draft} shell={item.shell} />
      {item.peer && <FromPeer title={item.peer.title} />}
      {lost ? (
        <span className="shrink-0 text-xs text-muted-foreground">{unadded ? QUEUE_WORDS.notAdded : QUEUE_WORDS.maybeNotAdded}</span>
      ) : (
        item.to && <ToWorker name={item.to.name} />
      )}
      {item.note && <span className="shrink-0 text-xs text-muted-foreground">{QUEUE_WORDS[item.note]}</span>}
      {/* One for a worker steers into that worker's turn, while it has one. */}
      {lost && onAddAgain && (
        <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => onAddAgain(item.id)}>
          {QUEUE_WORDS.addAgain}
        </Button>
      )}
      {push && (
        <TooltipIconButton
          tooltip={push === "steer" ? QUEUE_WORDS.steerTip : QUEUE_WORDS.sendNowTip}
          side="top"
          size="xs"
          className="text-muted-foreground"
          disabled={local}
          onClick={() => onSteer(item.id)}
        >
          <ArrowCurvedRight />
          {push === "steer" ? QUEUE_WORDS.steer : QUEUE_WORDS.sendNow}
        </TooltipIconButton>
      )}
      <TooltipIconButton tooltip={item.shell ? QUEUE_WORDS.deleteCommand : QUEUE_WORDS.deleteMessage} side="top" className="text-muted-foreground" disabled={local || (item.state === "delivered" && !item.refused)} onClick={() => onRemove(item.id)}>
        <Trash />
      </TooltipIconButton>
      {/* A drawing's answer is only deleted: it changes on its drawing. */}
      {!item.answer && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={QUEUE_WORDS.actions} className="text-muted-foreground aria-expanded:bg-fill" />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!lost && (!canEdit || local || item.state === "delivered" || !!item.peer || !!item.note)} onClick={() => onEdit(item.id)}>
              <EditPencil />
              Edit
            </DropdownMenuItem>
            {item.to?.ended && (
              <DropdownMenuItem onClick={() => onToSession(item.id)}>
                <ArrowUp />
                Send to the chat instead
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
