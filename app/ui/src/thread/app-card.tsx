import { type ReactNode, useContext, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { APP_WORDS as A, type AppCard, pageAsks } from "../../../shared/app-card";
import { DRAW_WORDS as D } from "../../../shared/draw";
import { OFFER_WORDS, useRaise } from "../../../shared/offer-state";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { threadSource } from "../daemon";
import { Expand } from "../icons";
import { daemonRun } from "../session/composer";
import { speakWith, type Stopped } from "./app-page";
import { DrawingFrame, Room } from "./drawing-frame";
import { KeptHold } from "./kept";

const Quiet = ({ children }: { children: ReactNode }) => (
  <p role="status" className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">{children}</p>
);

/** One load of the page, sealed in its frame, with what stops its calls under it. */
function Page({ item, session, beside, large, onLarge, onlyInline, onOpened, onFailed }: {
  item: AppCard;
  session: string;
  /** It asks in a chat beside the open one. */
  beside?: boolean;
  large: boolean;
  onLarge: (open: boolean) => void;
  onlyInline: () => void;
  onOpened: () => void;
  onFailed: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [stopped, setStopped] = useState<Stopped | null>(null);
  const keptBy = JSON.stringify([session, item.app]);
  const [page] = useState(() => speakWith({ frame: () => frame.current, session, card: item, onLarge, onlyInline, onStopped: setStopped, onFailed }));
  useEffect(() => page.place(large), [page, large]);
  useEffect(() => page.stop, [page]);
  // Its question to the user is in the composer's place, which the large view covers.
  const here = useSyncExternalStore(threadSource.subscribe, () => threadSource.get()?.id === session && pageAsks(threadSource.get()));
  const asking = here || beside;
  const shrink = useEffectEvent(() => onLarge(false));
  useEffect(() => {
    if (asking) shrink();
  }, [asking]);
  const { busy, error, raise } = useRaise(session, daemonRun);
  // The setup card comes up in the chat, which the large view covers.
  const signIn = () => {
    onLarge(false);
    void raise({ feature: "mcp", target: item.server }, () => setStopped(null));
  };
  const why = stopped && (
    <Quiet>
      {{ gone: A.gone, "sign-in": A.signIn, key: A.key }[stopped](item.server)}
      {stopped === "sign-in" && <Button variant="link-blue" size="inline" disabled={busy} onClick={signIn}>{busy ? OFFER_WORDS.checking : A.openSignIn}</Button>}
      {stopped === "sign-in" && error && <span role="alert" className="text-destructive">{error}</span>}
    </Quiet>
  );
  return (
    <>
      <div className={cx(!item.bare && "overflow-hidden rounded-row border border-border")}>
        <DrawingFrame
          ref={frame}
          src={`mockup://${session}/${item.app}/page`}
          title={item.title}
          keptBy={keptBy}
          locked={false}
          large={large}
          foot={why}
          speak={page}
          opening={A.opening(item.title)}
          onClose={() => onLarge(false)}
          onSaid={(said) => said.type === "ready" && onOpened()}
          onSilent={onFailed}
        />
      </div>
      {why}
    </>
  );
}

/** A tool's own page in the chat, live under its name: its tool at work, the page, or why there's none. */
export function AppRow({ item }: { item: AppCard }) {
  const at = useContext(SessionOfThread);
  const hold = useContext(KeptHold);
  const [large, setLarge] = useState(false);
  const [fits, setFits] = useState(true);
  const [opened, setOpened] = useState(false);
  const [load, setLoad] = useState(0);
  const [broken, setBroken] = useState(false);
  if (item.failed) return <div className="py-1.5"><Quiet>{A.failed(item.title)}</Quiet></div>;
  const show = (open: boolean) => {
    hold();
    setLarge(open);
  };
  const again = () => {
    setBroken(false);
    setLoad(load + 1);
  };
  const fail = () => {
    show(false);
    setOpened(false);
    setBroken(true);
  };
  let page = <Room words={A.opening(item.title)} />;
  if (broken) page = <Quiet>{A.silent}<Button variant="link-blue" size="inline" onClick={again}>{D.retry}</Button></Quiet>;
  else if (item.shown && at?.offline && !opened) page = <Quiet>{A.reconnect}</Quiet>;
  else if (item.shown && at) page = <Page key={load} item={item} session={at.id} beside={at.asking} large={large} onLarge={show} onlyInline={() => setFits(false)} onOpened={() => setOpened(true)} onFailed={fail} />;
  return (
    <div className="py-1.5 text-chat">
      <section aria-label={item.title} className="group/app flex w-full min-w-0 flex-col gap-3">
        <div className="flex items-start gap-4">
          <h3 className="min-w-0 flex-1 text-chat-h3 font-semibold wrap-anywhere text-chat-foreground">
            {item.title} <span className="text-sm font-normal text-muted-foreground">{item.server}</span>
          </h3>
          {opened && fits && (
            <TooltipIconButton tooltip={D.large} className="-my-1 opacity-0 group-focus-within/app:opacity-100 group-hover/app:opacity-100" onClick={() => show(true)}><Expand /></TooltipIconButton>
          )}
        </div>
        {page}
      </section>
    </div>
  );
}
