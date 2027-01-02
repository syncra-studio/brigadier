// Secure input pause card: lets the user type a password, API key or card directly into
// Brigadier's Keychain-sealed store without the value ever entering the chat or model context.
import { useState } from "react";

import { useResting } from "../../daemon";
import { Button } from "../button";
import { ErrorLine } from "../error-line";
import { Input } from "../input";
import { Kbd } from "../kbd";
import { Eye, EyeOff } from "../../icons";
import { Lock } from "../../icons/browser";
import { errorText, run } from "../../onboarding/api";
import { type ApprovalDecision, type PendingApproval, parseSecureForm, type SecureMeta } from "../../../../shared/cards";
import { ActionCard, ActionCardActions, ActionCardTitle, actionButton, StepCounter } from "./decision-parts";
import type { ApprovalStep } from "./approval";
import type { CardEsc } from "./send-button";
import { type Details, WalletForm } from "../../settings/vault-wallet";

export { parseSecureForm };

export function SecureFormCard({
  approval,
  meta,
  onAnswer,
  busy,
  error,
  step,
  onEsc,
}: {
  approval: PendingApproval;
  meta: SecureMeta;
  onAnswer: (decision: ApprovalDecision, reason?: string) => void;
  busy: boolean;
  error: string | null;
  step?: ApprovalStep;
  onEsc?: CardEsc;
}) {
  const kind = meta.kind ?? "login";
  const resting = useResting();
  const [label, setLabel] = useState(meta.label ?? "");
  const [username, setUsername] = useState("");
  const [secret, setSecret] = useState("");
  const [origin, setOrigin] = useState(meta.origin ?? "");
  const [details, setDetails] = useState<Details>({});
  const [shown, setShown] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const disabled = busy || saving;
  const canSave = secret.length > 0 && !disabled;

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const reply = (await run([
        "browser",
        "-",
        "credentials",
        "save",
        JSON.stringify({
          kind,
          label: label.trim(),
          origin: origin.trim(),
          username: username.trim(),
          secret,
          ...(kind === "card" ? { details } : {}),
          source: "Secure form",
        }),
      ])) as { ok?: boolean; item?: { id: string } };
      const id = reply?.item?.id;
      if (!id) throw new Error("Could not save secret to Brigadier's secure storage.");
      // Only the opaque credential id is returned to resolve the card — never the secret value.
      onAnswer("allow", id);
    } catch (cause: unknown) {
      setSaveError(errorText(cause) || "Could not save secret.");
      setSaving(false);
    }
  };

  return (
    <ActionCard aria-label="Secure input" data-action="secure-form">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || disabled) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat && !onEsc?.(true)) onAnswer("deny");
        }}
      >
        <div className="flex min-w-0 flex-col gap-2.5 px-4 pt-3.5 pb-2.5">
          <div className="flex min-w-0 items-center gap-2 text-code leading-5 text-card-kind svg:size-4 svg:shrink-0">
            <Lock aria-hidden />
            <span className="shrink-0">Secure input</span>
            {approval.agent && <span className="truncate">· {approval.agent}</span>}
            {step && step.total > 1 && (
              <StepCounter
                noun="request"
                at={step.index}
                count={step.total}
                canBack={step.index > 0}
                canForward={step.index < step.total - 1}
                onStep={(by) => step.onStep(step.index + by)}
                className="ms-auto"
              />
            )}
          </div>
          <ActionCardTitle>{approval.reason || "Enter secret privately"}</ActionCardTitle>
          <p className="text-xs text-quiet-foreground">
            Saved directly into Brigadier&apos;s encrypted storage — never sent to the chat or model.
          </p>
          <div className="grid gap-2 pt-1">
            {kind === "login" && (
              <div className="grid grid-cols-2 gap-2">
                <Input
                  value={origin}
                  onChange={(e) => setOrigin(e.target.value)}
                  placeholder="Website (e.g. github.com)"
                  aria-label="Website"
                  disabled={disabled}
                />
                <Input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Username or email"
                  aria-label="Username or email"
                  autoComplete="off"
                  disabled={disabled}
                />
              </div>
            )}
            {kind !== "login" && (
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={kind === "card" ? "Card label (e.g. Work Visa)" : "Label (e.g. Staging API key)"}
                aria-label="Label"
                disabled={disabled}
              />
            )}
            <div className="flex items-center gap-1.5">
              <Input
                type={shown ? "text" : "password"}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={kind === "login" ? "Password" : kind === "card" ? "Card number" : "Secret value"}
                aria-label="Secret value"
                autoComplete="new-password"
                autoFocus={!resting}
                disabled={disabled}
                className="flex-1"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={shown ? "Hide value" : "Show value"}
                onClick={() => setShown((v) => !v)}
              >
                {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </Button>
            </div>
            {kind === "card" && <WalletForm kind="card" details={details} shown={shown} disabled={disabled} onChange={setDetails} />}
          </div>
          {(saveError || error) && <ErrorLine error={saveError ?? error ?? ""} />}
        </div>
        <ActionCardActions>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => onAnswer("deny")}
            className={actionButton("outline")}
          >
            Cancel
            <Kbd variant="chip" aria-hidden>
              Esc
            </Kbd>
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={!canSave}
            className={actionButton("primary", "ms-auto")}
          >
            {saving ? "Saving…" : "Save & continue"}
            <Kbd variant="chip" aria-hidden>
              ⏎
            </Kbd>
          </Button>
        </ActionCardActions>
      </form>
    </ActionCard>
  );
}
