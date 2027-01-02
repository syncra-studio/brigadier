// A chat's `/mcp`, as the desktop's session/servers.tsx: its MCP servers, each with the connection the chat uses
// (agent · profile, host · source), as Add-ons lists a server's [D54, item 904]. Asked each time it opens.
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { maskEmails } from "../../../app/shared/accounts";
import { type ChatServer, SERVERS_WORDS } from "../../../app/shared/session/composer";
import { failure } from "../../../app/shared/session/run";
import { Mcp } from "../../../app/ui/src/icons";
import { forMac } from "../compose/state";
import { color } from "../theme";
import { Card, icon, ListRow } from "./group";
import { Sheet } from "./Sheet";

export function Servers({ id, onClose }: { id: string; onClose: () => void }) {
  const { run } = forMac();
  const [servers, setServers] = useState<ChatServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void run(["commands", id, "servers"]).then((reply) => {
      if (!live) return;
      setServers(reply.ok ? (reply.servers ?? []) : []);
      if (!reply.ok) setError(failure(reply));
    });
    return () => void (live = false);
  }, [id]);
  return (
    <Sheet title={SERVERS_WORDS.title} description={error ?? (servers?.length === 0 ? SERVERS_WORDS.empty : undefined)} onClose={onClose}>
      {servers && servers.length > 0 && (
        <Card>
          {servers.map((server) => (
            <ListRow
              key={server.name}
              icon={icon(Mcp)}
              title={server.name}
              line={[server.agent, maskEmails(server.profile), server.host, server.source].filter(Boolean).join(" · ")}
              end={server.on ? undefined : <Text style={{ color: color.mutedForeground }}>{SERVERS_WORDS.off}</Text>}
            />
          ))}
        </Card>
      )}
    </Sheet>
  );
}
