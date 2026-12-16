import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { isPointAttachment } from "../components/composer/attachments";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { attachDevicePoint, usePointTiles } from "../session/files";
import { HOME_DRAFT } from "../session/draft";
import { sizeOf, type Picture } from "./picture";

type Rect = { x: number; y: number; w: number; h: number };
type Point = { x: number; y: number };
type Element = { role: string; label: string; id: string; frame: [number, number, number, number] };
type Snapshot = { size: [number, number]; elements: Element[]; turn: number };
type Pin = { id: string; device: string; turn: number; rect: Rect };
type Layer = { el: Element; box: Rect };

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const rect = (x: number, y: number, w: number, h: number): Rect => {
  const left = clamp(x);
  const top = clamp(y);
  return { x: left, y: top, w: clamp(x + w) - left, h: clamp(y + h) - top };
};
const between = (a: Point, b: Point) => rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
const area = (r: Rect) => r.w * r.h;
const holds = (r: Rect, p: Point) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
const wordsOf = (el: Element) => el.label ? `${el.role} “${el.label}”` : el.role;
/** The inspector's words for the element under the pointer, read live or from the snapshot: its role and words, id, and frame in the screen's units. */
const inspected = (el: Element) => [wordsOf(el), el.id, `${el.frame.map(Math.round).slice(0, 2).join(",")} ${Math.round(el.frame[2])}×${Math.round(el.frame[3])}`].filter(Boolean).join(" · ");
const sizeLabel = (r: Rect, [w, h]: [number, number]) => `${Math.round(r.w * w)}×${Math.round(r.h * h)}`;

function Outline({ r, className, children }: { r: Rect; className: string; children?: ReactNode }) {
  return (
    <div className={cx("device-point-rect pointer-events-none absolute rounded-xs", className)} data-x={r.x * 100} data-y={r.y * 100} data-w={r.w * 100} data-h={r.h * 100}>
      {children}
    </div>
  );
}

/** Crop the frame at release, using the same quarter turn as the video. The touch canvas has no pixels. */
function crop(picture: Picture, turn: number, r: Rect, name: string): File | undefined {
  const { w, h } = sizeOf(picture);
  const [width, height] = turn % 2 ? [h, w] : [w, h];
  const padded = rect(r.x - 8 / width, r.y - 8 / height, r.w + 16 / width, r.h + 16 / height);
  const out = document.createElement("canvas");
  const scale = Math.min(1, 640 / Math.max(padded.w * width, padded.h * height));
  out.width = Math.max(1, Math.round(padded.w * width * scale));
  out.height = Math.max(1, Math.round(padded.h * height * scale));
  const g = out.getContext("2d");
  if (!g) return;
  g.translate((0.5 - padded.x) * width * scale, (0.5 - padded.y) * height * scale);
  g.rotate(-turn * Math.PI / 2);
  g.drawImage(picture, -w * scale / 2, -h * scale / 2, w * scale, h * scale);
  const data = out.toDataURL("image/png").split(",")[1];
  if (data) return new File([Uint8Array.fromBase64(data)], name, { type: "image/png" });
}

/** A native screen's view has no pixels (native.ts `sized`): the device's own screenshot stands in, as a bitmap. */
const shot = (device: string) => new Promise<ImageBitmap | undefined>((done) =>
  ask({ op: "sim_control", device, control: "shot" }, (reply) => reply.ok
    ? createImageBitmap(new Blob([Uint8Array.fromBase64(String(reply.png))], { type: "image/png" })).then(done, () => done(undefined))
    : done(undefined)));

export function useDevicePoint(
  owner: string | undefined,
  device: string | undefined,
  live: boolean,
  canvas: RefObject<HTMLCanvasElement | null>,
  shown: RefObject<{ picture?: Picture; turn: number }>,
  native: boolean,
) {
  const available = Boolean(owner && owner !== HOME_DRAFT && device && live);
  const [enabled, setEnabled] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [cursor, setCursor] = useState<Point>();
  const [drag, setDrag] = useState<Rect>();
  const start = useRef<{ point: Point; pointer: number; moved: boolean } | null>(null);
  const [pins, setPins] = useState<Pin[]>([]);
  // The element under the pointer, read live from the device as it moves (crates/cli/src/sim/tools.rs `hit`): one ask at a
  // time, the newest point next. Undefined till one answers; a turned iPhone's frames don't match the read, so the snapshot does.
  // Each answer keeps its turn and every element it named under the point, smallest first; one is used only where it holds the pointer.
  const [under, setUnder] = useState<{ stack: Layer[]; turn: number }>();
  // How many layers out from the smallest under the pointer the wheel has stepped; a move starts again at the smallest.
  const [depth, setDepth] = useState(0);
  const wheel = useRef(0);
  const [plane, setPlane] = useState<HTMLDivElement | null>(null);
  // Right-click: the point it was at, its layers listed to pick from.
  const [menu, setMenu] = useState<Point>();
  // Each Point session and device asks anew: a reply or queued point from the one before is dropped.
  const asking = useRef<{ busy: boolean; next?: Point; session: number }>({ busy: false, session: 0 });
  const { files, lit } = usePointTiles(owner ?? "");
  const picks = files.tiles.filter((id) => isPointAttachment(id) && files.all.get(id)?.state !== "failed");
  const pointing = available && enabled;
  const reset = () => {
    setCursor(undefined);
    setDrag(undefined);
    start.current = null;
  };
  const stop = () => {
    setEnabled(false);
    reset();
  };
  // Not on `available`: a stream reconnecting drops it for a moment, and Point stays on through that.
  useEffect(stop, [owner, device]);
  useEffect(() => {
    asking.current = { busy: false, session: asking.current.session + 1 };
    setUnder(undefined);
  }, [device, pointing]);
  const inspect = (p: Point) => {
    const queue = asking.current;
    // A turned iPhone's read is in its own axes, not the picture's: the snapshot, turned as it's drawn, answers instead.
    if (shown.current.turn % 4 !== 0) return;
    if (queue.busy) return void (queue.next = p);
    queue.busy = true;
    const turn = shown.current.turn;
    ask({ op: "sim_control", device, control: "hit", x: p.x, y: p.y, turn }, (reply) => {
      if (asking.current !== queue) return;
      queue.busy = false;
      const [w, h] = reply.ok ? reply.size ?? [0, 0] : [0, 0];
      const named: Element[] = reply.ok && reply.hit && w > 0 && h > 0 ? reply.stack ?? [reply.element] : [];
      const stack = named.map((e) => {
        const el = { role: String(e.role ?? ""), label: String(e.label ?? ""), id: String(e.id ?? ""), frame: e.frame };
        return { el, box: rect(el.frame[0] / w, el.frame[1] / h, el.frame[2] / w, el.frame[3] / h) };
      // No size, or most of the screen (the app itself or a backdrop): not what's pointed at.
      }).filter(({ box }) => area(box) > 0 && area(box) < 0.9);
      // A failed read falls back to the snapshot rather than keep the last outline.
      setUnder(reply.ok ? { stack, turn } : undefined);
      const next = queue.next;
      queue.next = undefined;
      if (next) inspect(next);
    });
  };
  useEffect(() => {
    if (!pointing) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = () => {
      const { turn } = shown.current;
      ask({ op: "sim_elements", device, turn }, (reply) => {
        if (gone) return;
        setSnapshot(reply.ok ? { size: reply.size, elements: reply.elements, turn } : undefined);
        timer = setTimeout(read, 1000);
      });
    };
    read();
    return () => {
      gone = true;
      clearTimeout(timer);
      setSnapshot(undefined);
    };
  }, [device, pointing]);
  useEffect(() => {
    if (!pointing) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [pointing]);

  const [width, height] = [canvas.current?.width ?? 0, canvas.current?.height ?? 0];
  const matches = snapshot && snapshot.turn === shown.current.turn && width > 0 && height > 0 && Math.abs(Math.log((snapshot.size[0] / snapshot.size[1]) / (width / height))) < 0.15;
  const size: [number, number] = matches ? snapshot.size : [width, height];
  const elements = matches ? snapshot.elements.map((el) => {
    const [x, y, w, h] = el.frame;
    return { el, box: rect(x / size[0], y / size[1], w / size[0], h / size[1]) };
  }).filter(({ box }) => area(box) > 0).sort((a, b) => area(a.box) - area(b.box)) : [];
  // Every element under the point, smallest first: the device's live answer (Android, or an upright iPhone) where what it
  // named holds the point, its answer lagging the moving pointer, and the snapshot's; each once.
  const layers = (p: Point) => {
    const live = under && under.turn === shown.current.turn && shown.current.turn % 4 === 0 ? under.stack : [];
    const all = [...live, ...elements].filter(({ box }) => holds(box, p)).sort((a, b) => area(a.box) - area(b.box));
    return all.filter((layer, i) => all.findIndex((o) => inspected(o.el) === inspected(layer.el)) === i);
  };
  const found = (p: Point) => {
    const all = layers(p);
    return all[Math.min(depth, all.length - 1)];
  };
  const spot = menu ?? (cursor && !start.current ? cursor : undefined);
  const hover = spot && found(spot);
  const count = spot ? layers(spot).length : 0;
  const above = hover && hover.box.y >= 0.08;
  // The wheel steps out to the parents of what's under the pointer, and back in; not scrolling a zoomed device under it,
  // which React's passive wheel can't stop.
  useEffect(() => {
    if (!plane || !pointing || !cursor) return;
    const step = (event: WheelEvent) => {
      if (start.current) return;
      event.preventDefault();
      wheel.current += event.deltaY;
      if (Math.abs(wheel.current) < 40) return;
      const out = wheel.current < 0;
      wheel.current = 0;
      setDepth((d) => Math.max(0, Math.min(count - 1, Math.min(d, count - 1) + (out ? 1 : -1))));
    };
    plane.addEventListener("wheel", step, { passive: false });
    return () => plane.removeEventListener("wheel", step);
  }, [plane, pointing, cursor, count]);
  // The picking pill's breadcrumb: what's under the pointer from the one shown outwards, outermost first, the last four.
  const stack = spot ? layers(spot) : [];
  const trail = stack.slice(Math.min(depth, stack.length - 1)).reverse().map(({ el }) => el.role).slice(-4);
  const at = (event: { currentTarget: HTMLDivElement; clientX: number; clientY: number }) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
  };
  const moved = (event: PointerEvent<HTMLDivElement>, a: Point, b: Point) =>
    Math.hypot((b.x - a.x) * event.currentTarget.clientWidth, (b.y - a.y) * event.currentTarget.clientHeight) > 6;

  function pick(event: PointerEvent<HTMLDivElement>) {
    const down = start.current;
    if (!down || down.pointer !== event.pointerId) return;
    const p = at(event);
    const box = between(down.point, p);
    const isArea = (down.moved || moved(event, down.point, p)) && box.w > 0 && box.h > 0;
    const target = isArea ? undefined : found(p);
    const r = isArea ? box : target?.box ?? rect(p.x - 22 / size[0], p.y - 22 / size[1], 44 / size[0], 44 / size[1]);
    const inside = isArea ? elements.filter(({ box: e }) =>
      Math.max(0, Math.min(e.x + e.w, r.x + r.w) - Math.max(e.x, r.x)) *
      Math.max(0, Math.min(e.y + e.h, r.y + r.h) - Math.max(e.y, r.y)) >= area(e) / 2) : [];
    const single = target?.el ?? (inside.length === 1 ? inside[0]?.el : undefined);
    const sizeText = sizeLabel(r, size);
    const title = single ? wordsOf(single) : `Area ${sizeText}`;
    const detail = target ? [target.el.id, sizeText].filter(Boolean).join(" · ") : single ? sizeText : inside.length ? `${inside.length} elements` : "No elements";
    reset();
    setCursor(p);
    take(r, title, detail);
  }

  function take(r: Rect, title: string, detail: string) {
    const picture = shown.current.picture;
    if (!owner || !device || !picture) return;
    const clean = (text: string, bytes: number) => {
      const safe = text.replace(/[<>:"/\\|?*]/g, " ").replaceAll(" — ", " · ");
      return new TextDecoder().decode(new TextEncoder().encode(safe).subarray(0, bytes)).replace(/�$/, "…");
    };
    const turn = shown.current.turn;
    const name = `${clean(title, 144)} — ${clean(detail, 90)}.png`;
    const id = `point-${crypto.randomUUID()}`;
    const attach = (file?: File) => {
      if (!file || !attachDevicePoint(owner, id, file)) return void showToast("Couldn’t attach the device pick", { tone: "error" });
      // Appended, not pruned: a screenshot answers late, after other picks, and only picks still attached show anyway.
      setPins((all) => [...all, { id, device, turn, rect: r }]);
    };
    if (!native) return attach(crop(picture, turn, r, name));
    const { w, h } = sizeOf(picture);
    void shot(device).then((bitmap) => {
      if (!bitmap) return attach(undefined);
      // The screenshot may be the framebuffer, as the stand-in is, or already turned as it's shown.
      const upright = turn % 2 === 1 && bitmap.width > bitmap.height !== w > h;
      attach(crop(bitmap, upright ? 0 : turn, r, name));
      bitmap.close();
    });
  }

  const visiblePins = pins.filter((pin) => pin.device === device && pin.turn === shown.current.turn && picks.includes(pin.id));
  const menuLayers = menu ? layers(menu) : [];
  const overlay = available && width > 0 && height > 0 && (pointing || visiblePins.length > 0) && (
    <ContextMenu onOpenChange={(open) => !open && setMenu(undefined)}>
      <ContextMenuTrigger render={<div
        ref={setPlane}
        data-slot="device-point-screen"
        data-ratio={width / height}
        className={cx("device-point-plane absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2", pointing ? "touch-none cursor-crosshair select-none" : "pointer-events-none")}
        onPointerDown={(event) => {
          if (!pointing || event.button !== 0 || start.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = { point: at(event), pointer: event.pointerId, moved: false };
          setCursor(undefined);
        }}
        onPointerMove={(event) => {
          const p = at(event);
          const down = start.current;
          if (!down) return (setCursor(p), setDepth(0), inspect(p));
          if (down.pointer !== event.pointerId) return;
          down.moved ||= moved(event, down.point, p);
          if (down.moved) setDrag(between(down.point, p));
        }}
        onPointerUp={pick}
        onLostPointerCapture={() => start.current && reset()}
        onPointerLeave={() => !start.current && setCursor(undefined)}
        onContextMenu={(event) => {
          if (!pointing || start.current) return;
          // Its own live read: the pointer may not have moved since Point came on.
          const p = at(event);
          setMenu(p);
          inspect(p);
        }}
      />}>
        {visiblePins.map((pin) => (
          <Outline key={pin.id} r={pin.rect} className={cx("border-2 transition-colors", lit === pin.id ? "border-link bg-picked" : "device-point-outline")}>
            <span className={cx("absolute -start-2 -top-2 flex size-4 items-center justify-center rounded-mockup-pin bg-mockup-pin text-2xs leading-none font-bold text-foreground shadow-mockup-pin transition-transform", lit === pin.id && "scale-125")}>
              {picks.indexOf(pin.id) + 1}
            </span>
          </Outline>
        ))}
        {pointing && hover && (
          <>
            <Outline r={hover.box} className="border-2 border-link bg-picked" />
            <span
              data-slot="device-point-label"
              data-x={hover.box.x * 100}
              data-y={(above ? hover.box.y : hover.box.y + hover.box.h) * 100}
              data-above={above ? "" : undefined}
              className={cx("device-point-label pointer-events-none absolute w-max max-w-full truncate rounded-badge bg-foreground px-1.5 py-0.5 text-2xs font-medium text-background", above ? "-mt-1" : "mt-1")}
            >
              {inspected(hover.el)}{count > 1 && ` · ${Math.min(depth, count - 1) + 1}/${count}`}
            </span>
          </>
        )}
        {pointing && drag && <Outline r={drag} className="border-2 border-dashed border-link bg-picked">
          <span className="absolute top-full start-0 mt-1 rounded-badge bg-foreground px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap text-background tabular-nums">{sizeLabel(drag, size)}</span>
        </Outline>}
      </ContextMenuTrigger>
      {pointing && (
        <ContextMenuContent>
          {menuLayers.map((layer, i) => (
            <ContextMenuItem key={inspected(layer.el)} onFocus={() => setDepth(i)} onPointerEnter={() => setDepth(i)}
              onClick={() => take(layer.box, wordsOf(layer.el), [layer.el.id, sizeLabel(layer.box, size)].filter(Boolean).join(" · "))}>
              {inspected(layer.el)}
            </ContextMenuItem>
          ))}
          {!menuLayers.length && <ContextMenuItem disabled>No elements read here</ContextMenuItem>}
        </ContextMenuContent>
      )}
    </ContextMenu>
  );

  // `chat`: the button stays in the pill while the device isn't live yet, greyed, so the pill keeps its width.
  return { available, chat: Boolean(owner && owner !== HOME_DRAFT), pointing, overlay, count: visiblePins.length, trail, toggle: () => pointing ? stop() : setEnabled(true), stop };
}
