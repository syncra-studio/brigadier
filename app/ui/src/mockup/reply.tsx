// What's new over the canvas's composer while the whole chat is closed: the agent at work, or its latest reply.
import { LatestReplyView } from "../session/minichat";
import type { Source } from "../thread/thread";
import { setView, useViewOf } from "./board";

/** `waits`: the user is asked something, which has the rail to itself. */
export function LatestReply({ id, row, source, working, waits }: { id: string; row: { state?: string; reason?: unknown } | undefined; source: Source; working: boolean; waits: boolean }) {
  const { chat, reading, dismissed } = useViewOf(id, (view) => view);
  return (
    <LatestReplyView
      id={id}
      row={row}
      source={source}
      working={working}
      waits={waits}
      state={{
        open: chat,
        reading,
        dismissed,
        onRead: (next) => setView(id, { reading: next }),
        onDismiss: (replyId) => setView(id, { dismissed: replyId, reading: null }),
      }}
    />
  );
}
