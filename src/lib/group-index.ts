// One pass over a list, grouped by a key (Phase 2 speed work, 29 Dec 2026).
//
// ⚠️ Why this exists. Inventory and Agents built each agent's figures with
// `trackedOrders.filter((order) => order.agentId === agent.id && …)`: 55 agents
// × ~6,700 orders = ~370,000 checks on every redraw, and the same again over
// agent stock three times per agent. Typing in Inventory search redrew the page
// and re-ran all of it, which is most of the 217ms freeze seen at 6x CPU
// slowdown after Phase 1.
//
// Grouping once keeps every group in the SAME order as the original list, so
// `(index.get(id) ?? []).filter(rest)` returns exactly what
// `list.filter((x) => key(x) === id && rest(x))` returned.

export function groupByKey<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const index = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = index.get(key);
    if (group) group.push(item);
    else index.set(key, [item]);
  }
  return index;
}

const NONE: never[] = [];

/** The group for `key`, or a shared empty list. Never mutate the result. */
export function groupOf<T, K>(index: Map<K, T[]>, key: K): readonly T[] {
  return index.get(key) ?? NONE;
}
