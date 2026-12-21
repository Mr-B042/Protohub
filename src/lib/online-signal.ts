/**
 * "Still online" signals (Bright, 21 Dec 2026).
 *
 * Every signed-in person's app writes a "last seen" time each minute, and each
 * one reaches every open screen. They were over a third of all live changes,
 * and each redrew the whole app though only two pages show who is online.
 */

/** The live row changes nothing about this person except when they were last seen. */
export function onlyLastSeenChanged(known: object, incoming: object): boolean {
  const before = known as Record<string, unknown>;
  return Object.entries(incoming).every(([key, value]) =>
    // Permissions and extra pages are never taken from a live row.
    key === "lastSeenAt" || key === "permissions" || key === "extraPages"
      || JSON.stringify(before[key] ?? null) === JSON.stringify(value ?? null)
  );
}

export type OnlineSignal = { lastSeenAt?: string; online?: boolean };

/** Put the signals held back while no page showed them onto the list. Same list back if nothing changed. */
export function applyOnlineSignals<T extends { id: string } & OnlineSignal>(people: T[], signals: Map<string, OnlineSignal>): T[] {
  let changed = false;
  const next = people.map((person) => {
    const signal = signals.get(person.id);
    if (!signal) return person;
    const online = "online" in signal ? signal.online : person.online;
    // The list may have been loaded again since: never put an older time over a newer one.
    const isNewer = Boolean(signal.lastSeenAt)
      && !(Date.parse(person.lastSeenAt ?? "") >= Date.parse(signal.lastSeenAt ?? ""));
    const lastSeenAt = isNewer ? signal.lastSeenAt : person.lastSeenAt;
    if (online === person.online && lastSeenAt === person.lastSeenAt) return person;
    changed = true;
    return { ...person, online, lastSeenAt };
  });
  return changed ? next : people;
}
