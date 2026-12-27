// How the phone's thread list follows the newest row through drags, momentum glides, growth, and inset changes.
import { useCallback, useRef, type RefObject } from "react";
import type { FlatList, LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

/** How far from the newest row, in points, the jump back to it shows. */
const AWAY = 200;

type FollowOptions<T> = {
  list: RefObject<FlatList<T> | null>;
  atEnd: RefObject<boolean>;
  follow: RefObject<boolean>;
  from: RefObject<number>;
  height: RefObject<number>;
  view: RefObject<number>;
  inset: RefObject<number>;
  live: boolean;
  placed: boolean;
  waits: () => boolean;
  typing: () => boolean;
  onPlaced: () => void;
  setReading: (reading: boolean) => void;
  setAway: (away: boolean) => void;
  setScrolled: (scrolled: boolean) => void;
};

/** Scroll, drag, glide, and inset handlers for `Rows` in `Thread.tsx`. */
export function useFollow<T>(opts: FollowOptions<T>) {
  // A drag or its glide is moving the list: growing content never snaps it back to the end till that stops.
  const moving = useRef(false);
  // Highest offset held while at the end during a drag: holding still while content grows stays at the end.
  const hold = useRef<number | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  const end = useCallback(() => {
    const { height, view, inset } = latest.current;
    return Math.max(0, height.current - view.current + inset.current);
  }, []);

  const toEnd = useCallback(() => {
    latest.current.list.current?.scrollToOffset({ offset: end(), animated: false });
  }, [end]);

  // At the newest row as the inset changes (the composer measured, or grown, after the list): still there after.
  const onInset = useCallback((e: { top: number; bottom: number }) => {
    const { inset, atEnd, typing } = latest.current;
    inset.current = e.bottom;
    if (atEnd.current && !moving.current && !typing()) toEnd();
  }, [toEnd]);

  const reset = useCallback(() => {
    moving.current = false;
    hold.current = null;
  }, []);

  const { atEnd, follow, from, height, view, inset, live, placed, waits, typing, onPlaced, setReading, setAway, setScrolled } = opts;

  const place = () => {
    if (height.current <= 0 || view.current <= 0) return;
    const wait = !placed && waits();
    if ((atEnd.current && !moving.current) || (!placed && !wait)) toEnd();
    if (!placed && !wait) onPlaced();
  };

  const settle = (e: NativeScrollEvent) => {
    height.current = e.contentSize.height;
    view.current = e.layoutMeasurement.height;
    moving.current = false;
    hold.current = null;
    if (atEnd.current && !typing()) place();
  };

  const handlers = {
    onScroll: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const prev = from.current;
      from.current = e.contentOffset.y;
      const left = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height + inset.current;
      // Initial inset changes also emit scroll events. Only a drag, Find or a focused field leaves the newest row.
      if (!placed || follow.current) return;
      // An island's end isn't the newest: the rows after it load in place.
      const near = live && left < 40;
      if (moving.current) {
        const bottom = Math.max(0, e.contentSize.height - e.layoutMeasurement.height + inset.current);
        if (near && (hold.current !== null || e.contentOffset.y > prev)) {
          atEnd.current = true;
          hold.current = Math.max(hold.current ?? -Infinity, Math.min(e.contentOffset.y, bottom));
        } else if (hold.current !== null) {
          if (e.contentOffset.y > hold.current) hold.current = Math.min(e.contentOffset.y, bottom);
          else if (e.contentOffset.y <= hold.current - 40) {
            hold.current = null;
            atEnd.current = false;
          }
        }
        setReading(!atEnd.current);
        setAway(!atEnd.current && left > AWAY);
        return;
      }
      atEnd.current = near;
      setReading(!near);
      setAway(left > AWAY);
    },
    // The list taller or shorter keeps the newest row in sight (the keyboard insets it instead).
    onLayout: (e: LayoutChangeEvent) => {
      view.current = e.nativeEvent.layout.height;
      place();
    },
    onContentSizeChange: (_w: number, h: number) => {
      height.current = h;
      // A field typed in stays in sight as it grows, over the newest row.
      if (!typing() && (atEnd.current || !placed)) place();
      // Rows that come in under a reader who scrolled up move nothing, so no scroll event says they're there.
      if (placed && !follow.current && !atEnd.current) setAway(h - from.current - view.current + inset.current > AWAY);
    },
    onScrollBeginDrag: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const left = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height + inset.current;
      const bottom = Math.max(0, e.contentSize.height - e.layoutMeasurement.height + inset.current);
      const wasAtEnd = !moving.current ? atEnd.current : left < 40;
      follow.current = false;
      moving.current = true;
      hold.current = wasAtEnd && live ? Math.min(e.contentOffset.y, bottom) : null;
      atEnd.current = hold.current !== null;
      setReading(!atEnd.current);
      setScrolled(true);
    },
    onScrollEndDrag: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const target = e.targetContentOffset?.y ?? e.contentOffset.y;
      const bottom = Math.max(0, e.contentSize.height - e.layoutMeasurement.height + inset.current);
      const targetLeft = bottom - target;
      const stays = hold.current !== null && target > Math.max(hold.current, Math.min(e.contentOffset.y, bottom)) - 40;
      atEnd.current = live && (targetLeft < 40 || stays);
      setReading(!atEnd.current);
      setAway(!atEnd.current && targetLeft > AWAY);
      hold.current = null;
      if (Math.abs(target - e.contentOffset.y) <= 1) settle(e);
    },
    onMomentumScrollBegin: () => {
      moving.current = true;
      hold.current = null;
    },
    onMomentumScrollEnd: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (moving.current) settle(e);
    },
  };

  return { end, onInset, reset, handlers };
}
