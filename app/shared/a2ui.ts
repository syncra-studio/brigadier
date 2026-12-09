export type A2uiAction = {
  id: string;
  name: string;
  source: string;
  context: Record<string, unknown>;
  userMessage?: string;
};

export type A2uiActionMessage = {
  version: "1.0";
  action: {
    surfaceId: string;
    sourceComponentId: string;
    name: string;
    timestamp: string;
    context: Record<string, unknown>;
    userMessage?: string;
  };
};

export function a2uiActionArgs(session: string, surfaceId: string, action: A2uiAction): string[] {
  const message: A2uiActionMessage = {
    version: "1.0",
    action: {
      surfaceId,
      sourceComponentId: action.source,
      name: action.name,
      timestamp: new Date().toISOString(),
      context: action.context,
      userMessage: action.userMessage,
    },
  };
  return ["a2ui", "action", session, surfaceId, JSON.stringify(message), "--cid", action.id];
}
