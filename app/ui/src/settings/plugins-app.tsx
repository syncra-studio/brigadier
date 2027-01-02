import { Button } from "../components/button";
import { Input } from "../components/input";

/** A service Brigadier can sign in to only through the user's own app [D591]. */
export type App = { link: string; steps: string[] };

/** Install's first part for such a service: the steps to make the app, and its Client ID. */
export function OwnApp({ name, app, clientId, onChange }: { name: string; app: App; clientId: string; onChange: (next: string) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex list-decimal flex-col gap-2 ps-5 text-label marker:text-quiet-foreground">
        {app.steps.map((step, at) => (
          <li key={at}>
            {step}
            {at === 0 && (
              <div className="mt-2">
                <Button variant="soft" size="sm" onClick={() => window.brigadier?.openLink(app.link)}>
                  Create your {name} app
                </Button>
              </div>
            )}
          </li>
        ))}
      </ol>
      <Input aria-label="Client ID" placeholder="Client ID" value={clientId} onChange={(event) => onChange(event.target.value)} className="h-8 font-mono text-xs" />
    </div>
  );
}
