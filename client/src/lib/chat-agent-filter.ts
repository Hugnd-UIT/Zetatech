export interface AgentFilterConversation {
  id: number;
  agent_key: string;
}

export interface AgentFilterOption {
  key: string;
}

export function nextSelectedIdForAgentFilter(
  selected: number | null,
  items: readonly AgentFilterConversation[],
  filter: string | null,
): number | null {
  if (selected === null || filter === null) return selected;

  const open = items.find((item) => item.id === selected);
  if (!open || open.agent_key !== filter) return null;

  return selected;
}

export function resolveDraftAgentKey(
  current: string,
  agents: readonly AgentFilterOption[],
  fallback: string | null,
  changed: boolean,
): string {
  const has = (key: string) => agents.some((agent) => agent.key === key);

  if (fallback && has(fallback)) {
    if (changed || !current || !has(current)) return fallback;
  }

  if (changed && fallback === null && has("coordinator")) return "coordinator";
  if (current && has(current)) return current;
  if (has("coordinator")) return "coordinator";

  return "";
}
