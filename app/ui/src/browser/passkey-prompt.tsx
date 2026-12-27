import { type RefObject, useEffect, useState } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { Popover, PopoverContent } from "../components/popover";
import { Segmented } from "../components/segmented";
import { RowText } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { Key, X } from "../icons";
import { followLayout } from "./follow";
import { useAgentHoldsAny } from "./overlay";
import { answerFromVault, askWindows, dismissPasskey, type PasskeyAsk, passkeyShown, type PasskeyWay, sendPin, startDevice, usePasskeyAsk } from "./passkeys";

/** A click meant for the page must not land on a card that just came up under it. */
const ARM_MS = 500;
/** Only an Escape pressed in the card is meant for it, not one for the page, Peek or a dialog over it. */
const CARD = "[data-slot=passkey-prompt]";
/** 12px in from the page area's top end corner. */
const INSET = 12;
const MAC = window.brigadier?.platform === "darwin";
const WINDOWS = window.brigadier?.platform === "win32";

const WAYS: Record<PasskeyWay, string> = { vault: "Vault", apple: "Apple", qr: "Phone or tablet", usb: "Security key" };

/** What the phone or key command is doing (crates/cli/src/passkey_device). */
const STATUS: Record<string, string> = {
  waiting_scan: "Scan this code with your phone's or tablet's camera. Keep Bluetooth on for both.",
  bluetooth_off: "Turn on Bluetooth on this computer, so your phone can be found nearby.",
  connecting: "Connecting to your phone…",
  confirm_phone: "Continue on your phone.",
  insert_key: "Insert your security key.",
  one_key: "More than one security key is plugged in. Leave only the one to use.",
  touch_key: "Touch your security key.",
  uv_required: "Touch your security key's fingerprint reader.",
  pin_required: "Enter your security key's PIN.",
  checking_pin: "Checking the PIN…",
};

const hostOf = (origin: string) => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

function Pin({ ask, armed }: { ask: PasskeyAsk; armed: boolean }) {
  const [pin, setPin] = useState("");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (pin && armed) sendPin(ask, pin);
      }}
    >
      <ErrorLine error={ask.message} />
      <div className="flex items-center gap-1.5">
        <Input autoFocus type="password" value={pin} onChange={(event) => setPin(event.target.value)} placeholder="PIN" aria-label="Security key PIN" autoComplete="off" className="min-w-0 flex-1" />
        <Button size="sm" type="submit" disabled={!pin || !armed}>
          Continue
        </Button>
      </div>
    </form>
  );
}

function Vault({ ask, armed }: { ask: PasskeyAsk; armed: boolean }) {
  const waiting = ask.busy && (ask.touchId ? "Waiting for Touch ID…" : "Working…");
  if (ask.create) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-quiet-foreground">{ask.touchId ? "It stays encrypted on this Mac, and Touch ID signs you in." : "It stays encrypted on this computer."}</p>
        <Button size="sm" disabled={!armed || ask.busy} onClick={() => void answerFromVault(ask)}>
          {waiting || "Save passkey in Brigadier Vault"}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-quiet-foreground">{waiting || (ask.touchId ? "Choose a passkey, then use Touch ID." : "Choose a passkey.")}</p>
      <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {ask.passkeys.map((passkey) => (
          <button
            key={passkey.id}
            type="button"
            disabled={!armed || ask.busy}
            onClick={() => void answerFromVault(ask, passkey)}
            className="flex cursor-pointer items-center gap-2.5 rounded-control bg-fill-subtle px-3 py-2 text-start hover:bg-fill-hover focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled"
          >
            <Key aria-hidden className="size-icon-sm shrink-0 text-quiet-foreground" />
            <RowText title={passkey.userName || passkey.userDisplayName || "Passkey"} line={passkey.userName && passkey.userDisplayName !== passkey.userName ? passkey.userDisplayName : passkey.rpId} truncate />
          </button>
        ))}
      </div>
    </div>
  );
}

/** No passkey of the vault's fits, so nothing starts until the user says where theirs is. */
function Choose({ ask, armed }: { ask: PasskeyAsk; armed: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-quiet-foreground">{ask.create ? "Choose where to save it." : "Choose where your passkey is."}</p>
      {ask.ways.map((way) => (
        <Button key={way} size="sm" variant="secondary" disabled={!armed} onClick={() => startDevice(ask, way)}>
          {way === "apple" ? "Apple Passwords" : WAYS[way]}
        </Button>
      ))}
      {!ask.create && !ask.apple && <p className="text-xs text-quiet-foreground">Is it in Apple Passwords? Use it through your phone, or open this page in another browser.</p>}
    </div>
  );
}

function Device({ ask, way, armed }: { ask: PasskeyAsk; way: PasskeyWay; armed: boolean }) {
  const { error, status, svg } = ask;
  if (error) {
    const denied = error.name === "BluetoothDenied";
    return (
      <div className="flex flex-col gap-2">
        <ErrorLine error={error.message} />
        <div className="flex items-center justify-end gap-1.5">
          {denied && MAC && (
            <Button size="sm" variant="ghost" onClick={() => void window.brigadierShell.openPermissionSettings("bluetooth")}>
              Open System Settings
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => startDevice(ask, way)}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  const scanning = way === "qr" && (!status || status === "waiting_scan" || status === "bluetooth_off");
  return (
    <div className="flex flex-col gap-3">
      {scanning &&
        (svg ? (
          // Rust's SVG as an image, never as markup; it brings its own light ground, so a phone reads it in either theme.
          <img data-slot="passkey-qr" alt="Passkey QR code" className="size-48 shrink-0 self-center rounded-settings" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />
        ) : (
          <Skeleton className="size-48 shrink-0 self-center rounded-settings" />
        ))}
      <p role="status" className="text-xs text-quiet-foreground">
        {STATUS[status ?? ""] ?? (way === "apple" ? "Continue in Apple's window." : way === "qr" ? "Getting a code…" : "Looking for your security key…")}
      </p>
      {status === "pin_required" && <Pin key={ask.message} ask={ask} armed={armed} />}
    </div>
  );
}

function Prompt({ ask, anchor }: { ask: PasskeyAsk; anchor: RefObject<HTMLElement | null> }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => passkeyShown(ask), []);
  const site = hostOf(ask.origin);
  const user = ask.options.user?.name;
  const title = ask.create ? "Create a passkey" : "Sign in with a passkey";
  return (
    <PopoverContent
      anchor={anchor}
      side="bottom"
      align="end"
      sideOffset={({ anchor: box }) => INSET - box.height}
      alignOffset={INSET}
      data-slot="passkey-prompt"
      aria-label={`${title} for ${site}`}
      // Not a menu: the page stays live around it.
      data-above-page
      padded={false}
      initialFocus={false}
      className="flex w-84 flex-col gap-3 p-4"
    >
      <div className="flex items-start gap-2.5">
        <Key aria-hidden className="mt-0.5 size-icon-md shrink-0 text-quiet-foreground" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-xs wrap-anywhere text-quiet-foreground">
            {ask.create && user ? `${user} on ${site}` : site}
            {ask.topOrigin && `, inside ${hostOf(ask.topOrigin)}`}
          </span>
        </div>
        <TooltipIconButton tooltip="Cancel" size="icon-xs" onClick={() => dismissPasskey(ask)}>
          <X />
        </TooltipIconButton>
      </div>
      {ask.way && ask.ways.length > 1 && (
        <Segmented<PasskeyWay> fill label="Where the passkey is" value={ask.way} options={ask.ways.map((value) => ({ value, label: WAYS[value] }))} disabled={ask.busy} onChange={(way) => startDevice(ask, way)} />
      )}
      {ask.way === "vault" ? (
        <>
          <Vault ask={ask} armed={armed} />
          <ErrorLine error={ask.error?.message} />
        </>
      ) : ask.way ? (
        <Device ask={ask} way={ask.way} armed={armed} />
      ) : (
        ask.ways.length > 0 && <Choose ask={ask} armed={armed} />
      )}
      {ask.why && <p className="text-xs text-quiet-foreground">{ask.why}</p>}
      {WINDOWS && (
        <Button size="sm" variant="secondary" disabled={!armed || ask.busy} onClick={() => askWindows(ask)}>
          Windows Hello, phone or security key
        </Button>
      )}
    </PopoverContent>
  );
}

/**
 * A page's passkey request, in the top end corner of `anchor`, a tab's page: the vault's own passkeys, Apple's
 * window, a phone by its QR code, or a USB security key. The page stays live around it, and it goes only when answered,
 * closed or ended by the page. One asked while an agent holds the tab waits for the user to have it, and an agent taking
 * the tab back ends the one the user had: a passkey is the user's to give.
 */
export function PasskeyPrompt({ tab, anchor }: { tab: string; anchor: RefObject<HTMLElement | null> }) {
  const ask = usePasskeyAsk(tab);
  const held = useAgentHoldsAny([tab]);
  const [visible, setVisible] = useState(false);
  const shown = ask !== undefined && !held;
  useEffect(() => {
    if (!shown) return;
    return followLayout(
      () => [anchor.current],
      () => {
        const element = anchor.current;
        const box = element && !element.closest("[inert]") ? element.getBoundingClientRect() : null;
        setVisible(box !== null && box.width > 0 && box.height > 0);
      },
    );
  }, [anchor, shown]);
  if (!shown) return null;
  return (
    <Popover open={visible} onOpenChange={(open, { reason, event }) => !open && reason === "escape-key" && event.target instanceof Element && event.target.closest(CARD) && dismissPasskey(ask)}>
      <Prompt key={ask.id} ask={ask} anchor={anchor} />
    </Popover>
  );
}
