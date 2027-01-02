import { useEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Mcp } from "../icons";
import { maskEmails } from "../../../shared/accounts";
import { type ChatServer, SERVERS_WORDS } from "../../../shared/session/composer";
import { failure } from "../../../shared/session/run";
import { ask } from "../daemon";

/**
 * A chat's `/mcp`: its MCP servers, each with the connection the chat uses, as Add-ons lists a server's
 * connections: agent · profile, then host · source [D54, item 904]. Asked each time it opens.
 */
export function ServersDialog({ owner, open, onClose }: { owner: string; open: boolean; onClose: () => void }) {
  const [servers, setServers] = useState<ChatServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError(null);
    ask({ op: "run", args: ["commands", owner, "servers"] }, (reply) => {
      if (!live) return;
      setServers(reply.ok ? (reply.servers ?? []) : []);
      if (!reply.ok) setError(failure(reply));
    });
    return () => void (live = false);
  }, [open, owner]);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{SERVERS_WORDS.title}</DialogTitle>
          {servers?.length === 0 && !error && <DialogDescription>{SERVERS_WORDS.empty}</DialogDescription>}
        </DialogHeader>
        <ErrorLine error={error} />
        {servers && servers.length > 0 && (
          <ul className="flex max-h-command-list flex-col gap-2 overflow-y-auto">
            {servers.map((server) => (
              <li key={server.name} className="flex items-start gap-3 py-1">
                <Mcp aria-hidden className="mt-0.5 size-icon-md shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex items-center gap-1.5 text-label font-medium">
                    {server.name}
                    {!server.on && <Badge variant="secondary">{SERVERS_WORDS.off}</Badge>}
                  </span>
                  <span className="text-xs text-quiet-foreground">{server.agent} · {maskEmails(server.profile)}</span>
                  {(server.host || server.source) && <span className="break-all text-xs text-quiet-foreground">{[server.host, server.source].filter(Boolean).join(" · ")}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
