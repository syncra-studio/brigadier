import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { CopyButton } from "../components/copy-button";
import { ErrorLine } from "../components/error-line";
import { Switch } from "../components/switch";
import { Skeleton } from "../components/skeleton";
import { ProgressLine } from "../components/progress-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { showToast } from "../components/toast";
import { dropDevicePin } from "../sidebar/pin-store";
import { ask, useDaemon } from "../daemon";
import { useAddDevice } from "../device/add";
import { MAC } from "../device/menus";
import { useDeviceList } from "../device/views";
import { ArrowUpRight, Check, Code, Cursor, Download, Phone, PlayCircle, Plus, Stack, Tools } from "../icons";
import { errorText, run } from "../onboarding/api";
import { SettingsPage, SettingsSection } from "./parts";
import { DEVICE_WORDS as DW, type Kept, type Listed, type Platform, percent, type Setup, SIMULATOR_WORDS as W } from "../../../shared/device";
import { gb } from "../../../shared/storage";

/** `brigadier sim status`, as Rust says it. `helper` is null in a build without the download. */
type Status = { helper: Setup | null; size: number; removable: boolean; ios: boolean; xcode: Setup; runtime: Setup; android: Setup; jdk: Setup; jdk_home: string | null; openh264: Setup | null; codec_on: boolean; openh264_owned: boolean; kept: Kept[] };
/** What the page's buttons do; the gallery draws it without them. */
type Acts = { download: () => void; install: (which: "ios" | "android" | "jdk" | "openh264") => void; remove: () => Promise<unknown>; licence: () => Promise<string>; codec: (on: boolean) => Promise<unknown>; removeCodec: () => Promise<unknown> };

// Read again this often when settled, and this often while something downloads or installs.
const STATUS_MS = 2000;
const GOING_MS = 500;

// The last status read, kept across launches: the page paints it at once and reads again quietly, as Computer Use's does [D322].
const KEPT = "simulators.status";
const ROWS = ["xcode", "runtime", "android", "jdk"] as const;
const CHECKING: Status = { helper: null, size: 0, removable: false, ios: true, xcode: { kind: "checking" }, runtime: { kind: "checking" }, android: { kind: "checking" }, jdk: { kind: "checking" }, jdk_home: null, openh264: null, codec_on: true, openh264_owned: false, kept: [] };
const keptStatus = (): Status => {
  try {
    return { ...CHECKING, ...(JSON.parse(localStorage.getItem(KEPT) ?? "null") as Partial<Status> | null) };
  } catch {
    return CHECKING;
  }
};
/** What Rust can't say yet stays as it was last known. */
const known = (next: Status, last: Status): Status => ({ ...next, ...Object.fromEntries(ROWS.map((each) => [each, next[each].kind === "checking" ? last[each] : next[each]])) });

/** Settings › Simulators, read from Rust every 2 s (0.5 s while something runs); a click shows as going at once. */
export function SimulatorsPage({ embedded = false, before = false, onDownload }: { embedded?: boolean; before?: boolean; onDownload?: () => void } = {}) {
  const { daemon } = useDaemon();
  const [status, setStatus] = useState<Status>(keptStatus);
  const [error, setError] = useState<string | null>(null);
  const [listed, listDevices] = useDeviceList();
  const adder = useAddDevice(listDevices);
  const going = useRef(false);
  useEffect(() => {
    if (daemon) listDevices();
  }, [daemon, listDevices]);
  const load = () =>
    run(["sim", "status"]).then(
      (reply) => {
        const next = reply as Status;
        going.current = [next.helper, next.runtime, next.android, next.jdk, next.openh264].some((each) => each?.kind === "going");
        setStatus((last) => {
          const shown = known(next, last);
          // A bar isn't kept: on the next launch the row reads again.
          if (!going.current) localStorage.setItem(KEPT, JSON.stringify(shown));
          return shown;
        });
        setError(null);
      },
      (cause: unknown) => setError(errorText(cause)),
    );
  useEffect(() => {
    let timer = 0;
    let gone = false;
    const tick = () =>
      void load().finally(() => {
        if (!gone) timer = window.setTimeout(tick, going.current ? GOING_MS : STATUS_MS);
      });
    tick();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, []);
  const show = (key: "helper" | "runtime" | "android" | "jdk" | "openh264") => setStatus((last) => ({ ...last, [key]: { kind: "going", done: 0, size: 1 } }));
  const fail = (cause: unknown) => { setError(errorText(cause)); void load(); };
  const acts: Acts = {
    download: () => {
      show("helper");
      void run(["sim", "download"]).then(() => {
        onDownload?.();
        void load();
      }, fail);
    },
    install: (which) => (show(which === "ios" ? "runtime" : which), void run(["sim", "install", which, ...(which === "android" ? ["--accept-licence"] : [])]).then(load, fail)),
    remove: () => run(["sim", "remove"]).then(load, fail),
    licence: () => run(["sim", "licence"]).then((reply) => (reply as { text: string }).text),
    codec: (on) => {
      setStatus((last) => ({ ...last, codec_on: on }));
      return run(["sim", "codec", String(on)]).then(load, (cause: unknown) => { fail(cause); void load(); });
    },
    removeCodec: () => run(["sim", "remove", "openh264"]).then(load, fail),
  };
  const deleteDevice = (device: Listed) =>
    new Promise<void>((done) => {
      ask({ op: "sim_delete", device: device.id }, (reply) => {
        if (reply.ok) {
          showToast(`Deleted ${device.name}`, { tone: "success" });
          dropDevicePin(device.id);
          listDevices();
        } else {
          showToast(String(reply.error), { tone: "error" });
        }
        done();
      });
    });
  // With no download in this build, the row is there only for Remove of Brigadier's Android tool.
  const helper: Setup | null = status.helper?.kind === "ready" ? { kind: "ready", line: W.helperReady(status.size) } : (status.helper ?? (status.removable ? { kind: "ready", line: W.androidTools } : null));
  const devices = Array.isArray(listed) ? listed : undefined;
  return (
    <>
      {adder.dialog}
      <SimulatorsView
        embedded={embedded}
        before={before}
        helper={helper}
        size={status.size}
        kept={W.kept(status.kept, gb)}
        xcode={status.xcode}
        runtime={status.runtime}
        android={status.android}
        jdk={status.jdk}
        jdkHome={status.jdk_home}
        removable={status.removable}
        ios={status.ios}
        codec={window.brigadier?.platform === "linux" ? { setup: status.openh264 ?? { kind: "checking" }, on: status.codec_on, owned: status.openh264_owned } : window.brigadier?.platform === "win32" ? { on: status.codec_on, owned: false } : undefined}
        devices={devices}
        onAdd={(platform) => adder.open(platform)}
        onDelete={deleteDevice}
        error={error}
        acts={acts}
      />
    </>
  );
}

/**
 * Settings › Simulators: the download with its size and Remove, and per platform what's missing with one Install each
 * and its progress. Nothing installs without that click; Android's shows Google's licence first.
 */
function SimulatorsView({
  embedded = false,
  before = false,
  helper,
  size,
  kept,
  xcode,
  runtime,
  android,
  jdk = { kind: "absent" },
  jdkHome = null,
  removable = false,
  ios = true,
  removing = false,
  codec,
  devices,
  onAdd,
  onDelete,
  error,
  acts,
}: {
  embedded?: boolean;
  /** Not installed yet: what it gives and the tools it needs, only read. */
  before?: boolean;
  helper: Setup | null;
  size: number;
  /** What Remove leaves, with its size and where it is. */
  kept: string;
  xcode: Setup;
  runtime: Setup;
  android: Setup;
  /** A JDK for Gradle: the system's, Brigadier's or missing. */
  jdk?: Setup;
  /** Brigadier's JDK's home, for the user's own terminal. */
  jdkHome?: string | null;
  /** Brigadier's Android tool is there to remove, whatever the helper's row says. */
  removable?: boolean;
  /** False on an Intel build: Xcode 27 doesn't run there. */
  ios?: boolean;
  removing?: boolean;
  /** Linux's OpenH264 row and switch; Windows' switch alone (D87, D91). */
  codec?: { setup?: Setup; on: boolean; owned: boolean };
  /** All real simulators and emulators on this machine, for creation and cleanup. */
  devices?: Listed[];
  onAdd?: (platform: Platform) => void;
  onDelete?: (device: Listed) => Promise<void>;
  error?: string | null;
  acts?: Acts;
}) {
  const [asking, setAsking] = useState(removing);
  const [busy, setBusy] = useState(false);
  const [codecBusy, setCodecBusy] = useState(false);
  const [deleting, setDeleting] = useState<Listed | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  // Android's Install: Google's licence, read when asked, then accepted or not.
  const [licence, setLicence] = useState<{ text?: string; error?: string } | null>(null);
  const readLicence = () => {
    setLicence({});
    acts?.licence().then(
      // Not if it was closed while it read.
      (text) => setLicence((open) => open && { text }),
      (cause: unknown) => setLicence((open) => open && { error: errorText(cause) }),
    );
  };
  const remove = () => {
    setBusy(true);
    void (acts?.remove() ?? Promise.resolve()).finally(() => (setBusy(false), setAsking(false)));
  };
  if (before)
    return (
      <>
        <SettingsSection title={W.gets}>
          <SettingsCard>
            {/* The first row is iOS, a Mac's alone. */}
            {W.getsRows.map(([title, line], index) => (MAC || index > 0) && (
              <SettingsRow key={title} icon={[<Phone />, <Phone />, <Cursor />][index]} label={title} description={line} />
            ))}
          </SettingsCard>
        </SettingsSection>
        <SettingsSection title={W.beforeInstall}>
          <SettingsCard>
            {MAC && ios && <SetupRow icon={<Tools />} label={W.xcode} setup={xcode} absent={W.xcodeAbsent} action={<>{W.installXcode}<ArrowUpRight aria-hidden /></>} href={W.appStore} />}
            <SettingsRow icon={<Stack />} label={W.androidSdk} description={android.kind === "ready" ? android.line : W.androidLater}>
              {android.kind === "ready" ? <Installed /> : <span className="text-label text-quiet-foreground">{W.later}</span>}
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      </>
    );
  const sections = (
    <>
      {embedded && <ErrorLine error={error} />}
      {helper && (
        <SettingsSection title={W.download}>
          <SettingsCard>
            <SetupRow icon={<Download />} label={W.helper} setup={helper} absent={W.helperAbsent(size)} action={W.download} going={W.downloading} onClick={acts?.download} keep={removable}>
              <Button variant="soft-destructive" size="sm" onClick={() => setAsking(true)}>
                {W.remove}…
              </Button>
              <ConfirmDialog open={asking} onOpenChange={setAsking} title={W.removeTitle} description={W.removeBody(kept, MAC)} confirm={W.remove} destructive busy={busy} onConfirm={remove} />
            </SetupRow>
          </SettingsCard>
        </SettingsSection>
      )}
      {window.brigadier?.platform !== "linux" && window.brigadier?.platform !== "win32" && (
        <SettingsSection title="iOS">
          <SettingsCard>
            {ios ? (
              <>
                <SetupRow
                  icon={<Tools />}
                  label={W.xcode}
                  setup={xcode}
                  absent={W.xcodeAbsent}
                  action={
                    <>
                      {W.installXcode}
                      <ArrowUpRight aria-hidden />
                    </>
                  }
                  href={W.appStore}
                />
                <SetupRow icon={<Phone />} label={W.runtime} setup={xcode.kind === "ready" || xcode.kind === "checking" ? runtime : { kind: "absent" }} absent={W.runtimeAbsent} action={W.install} off={xcode.kind !== "ready"} onClick={() => acts?.install("ios")} />
              </>
            ) : (
              <SettingsRow icon={<Tools />} label={W.xcode} description={W.appleSilicon} />
            )}
          </SettingsCard>
        </SettingsSection>
      )}
      <SettingsSection title="Android">
        <SettingsCard>
          <SetupRow icon={<Stack />} label={W.androidSdk} setup={android} absent={W.androidAbsent} action={W.androidInstall} onClick={readLicence} />
          <SetupRow
            icon={<Code />}
            label={W.buildTools}
            setup={jdk}
            absent={W.buildToolsAbsent}
            action={W.buildToolsInstall}
            going={W.buildToolsDownloading}
            onClick={() => acts?.install("jdk")}
            note={jdk.kind === "ready" && (<>
              {android.kind === "absent" && <span className="block">{W.buildToolsNeedsSdk}</span>}
              {jdkHome && <JavaHome line={W.javaHome(jdkHome, window.brigadier?.platform === "win32")} />}
            </>)}
          />
          {codec && <>
            {codec.setup && <SetupRow icon={<PlayCircle />} label={W.openh264} setup={codec.setup} absent={W.openh264Absent} action={W.install} going={W.openh264Downloading} onClick={() => acts?.install("openh264")} keep={codec.owned}>
              {codec.owned && <Button variant="soft-destructive" size="sm" disabled={codecBusy} onClick={() => {
                setCodecBusy(true);
                void (acts?.removeCodec() ?? Promise.resolve()).finally(() => setCodecBusy(false));
              }}>{W.remove}</Button>}
            </SetupRow>}
            <SettingsRow icon={<PlayCircle />} label={W.openh264On} description={codec.setup ? <>{W.openh264Credit} <a className="underline" href={W.openh264Terms} target="_blank" rel="noreferrer">{W.openh264Licence}</a></> : W.h264Note}>
              <Switch aria-label={W.openh264On} checked={codec.on} disabled={codecBusy} onCheckedChange={(on) => {
                setCodecBusy(true);
                void (acts?.codec(on) ?? Promise.resolve()).finally(() => setCodecBusy(false));
              }} />
            </SettingsRow>
          </>}
          <ConfirmDialog
            open={licence !== null}
            onOpenChange={(open) => !open && setLicence(null)}
            title={W.licenceTitle}
            frame="max-w-install-dialog gap-4 p-5"
            description={licence?.error ?? W.licenceLine}
            confirm={W.licenceAccept}
            disabled={!licence?.text}
            onConfirm={() => (setLicence(null), acts?.install("android"))}
          >
            {/* A fixed height, so the card keeps its size, and its centre, as the text comes. */}
            <div className="h-80 overflow-y-auto text-xs whitespace-pre-wrap break-words text-muted-foreground">{licence?.text ?? (licence?.error ? "" : W.licenceLoading)}</div>
          </ConfirmDialog>
        </SettingsCard>
      </SettingsSection>
      {onAdd && (
        <SettingsSection title={DW.devices}>
          <SettingsCard>
            <SettingsRow icon={<Plus />} label="Create a device" description="New devices are shared across all chats.">
              <div className="flex items-center gap-2">
                {MAC && ios && (
                  <Button variant="soft" size="sm" disabled={runtime.kind !== "ready"} onClick={() => onAdd("ios")}>
                    {DW.newSimulator}
                  </Button>
                )}
                <Button variant="soft" size="sm" disabled={android.kind !== "ready"} onClick={() => onAdd("android")}>
                  {DW.newEmulator}
                </Button>
              </div>
            </SettingsRow>
            {devices && devices.length > 0 ? (
              devices.map((each) => (
                <SettingsRow
                  key={each.id}
                  icon={<Phone />}
                  label={each.name}
                  description={`${each.os} · ${each.booted ? DW.running : DW.shutDownTitle}`}
                >
                  {onDelete && (
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(each)}>
                      {DW.delete}
                    </Button>
                  )}
                </SettingsRow>
              ))
            ) : (
              <SettingsRow icon={<Phone />} label={DW.none} description={MAC && ios ? "Install iOS or the Android SDK above, then create a device." : "Install the Android SDK above, then create a device."} />
            )}
          </SettingsCard>
          <ConfirmDialog
            open={deleting !== null}
            onOpenChange={(open) => !open && !deleteBusy && setDeleting(null)}
            title={deleting ? DW.deleteDeviceTitle(deleting.name) : ""}
            description={DW.deleteDeviceBody}
            confirm={DW.delete}
            destructive
            busy={deleteBusy}
            onConfirm={() => {
              if (!deleting || !onDelete) return;
              setDeleteBusy(true);
              void onDelete(deleting).finally(() => (setDeleteBusy(false), setDeleting(null)));
            }}
          />
        </SettingsSection>
      )}
    </>
  );
  return embedded ? sections : <SettingsPage title={W.title} description={error ?? W.description}>{sections}</SettingsPage>;
}

/** One download or install: its words and one button (or link), its bar while it runs, its error and Try again, or what's there. */
function SetupRow({
  icon,
  label,
  setup,
  absent,
  action,
  off,
  going,
  onClick,
  href,
  keep = false,
  note,
  children,
}: {
  icon?: ReactNode;
  label: string;
  setup: Setup;
  absent: string;
  action: ReactNode;
  off?: boolean;
  /** The bar's words, "Installing <label>…" unless given. */
  going?: string;
  onClick?: () => void;
  /** A page the button opens instead. */
  href?: string;
  /** Its children show when it isn't ready too. */
  keep?: boolean;
  /** More under a ready row's line. */
  note?: ReactNode;
  /** What a ready row offers. */
  children?: ReactNode;
}) {
  const link = href ? { nativeButton: false, render: <a href={href} target="_blank" rel="noreferrer" /> } : {};
  return (
    <SettingsRow
      icon={icon}
      label={label}
      description={
        setup.kind === "going" ? (
          <ProgressLine
            title={going ?? (setup.step ? W.steps[setup.step] : W.installing(label))}
            done={setup.done}
            total={setup.size}
            meta={setup.size <= 1 ? undefined : setup.step ? `${gb(setup.done)} of ${gb(setup.size)}` : percent(setup.done, setup.size)}
          />
        ) : setup.kind === "ready" ? (
          <>
            {setup.line}
            {note}
          </>
        ) : setup.kind === "checking" ? (
          <Skeleton className="h-lh w-48" />
        ) : (
          absent
        )
      }
      error={setup.kind === "failed" ? setup.reason : null}
    >
      {setup.kind === "ready" ? (children ?? <Installed />) : setup.kind === "going" || setup.kind === "checking" ? null : (
        <>
          {keep && children}
          <Button variant={setup.kind === "failed" ? "soft" : "default"} size="sm" disabled={off} onClick={onClick} {...link}>
            {setup.kind === "failed" ? W.tryAgain : action}
          </Button>
        </>
      )}
    </SettingsRow>
  );
}

/** How the user's own terminal finds Brigadier's JDK: a line to copy, never written to their shell files. */
function JavaHome({ line }: { line: string }) {
  return (
    <span className="mt-1.5 flex flex-col gap-1">
      {W.buildToolsTerminal}
      <span className="flex min-w-0 items-center gap-1 rounded-control bg-fill-subtle ps-3 pe-1">
        <code className="min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-xs whitespace-nowrap text-muted-foreground select-text">{line}</code>
        <CopyButton text={line} tooltip={W.copyLine} size="icon-sm" variant="ghost" />
      </span>
    </span>
  );
}

/** A tool that's there: the pen's green tick. */
function Installed() {
  return (
    <span className="flex items-center gap-1.5 text-label font-medium text-success">
      <Check aria-hidden className="size-icon-sm" />
      {W.installed}
    </span>
  );
}
