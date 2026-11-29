import type { Activity } from "./types";

export function mergeActivities(current: Activity[], incoming: Activity[]): Activity[] {
  const map = new Map<number, Activity>();

  for (const item of current) map.set(item.seq, item);
  for (const item of incoming) map.set(item.seq, item);

  return [...map.values()].sort((left, right) => left.seq - right.seq);
}
