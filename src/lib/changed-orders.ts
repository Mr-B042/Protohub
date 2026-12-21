/**
 * Every row that changed since the last look, however many (Bright, 21 Dec 2026).
 *
 * The catch-up asked for the newest 100 changes, then moved its "seen up to
 * here" mark past all of them. After a longer gap (a phone asleep, a bulk
 * change) anything beyond the 100th stayed old on screen until a full reload.
 *
 * Rows can move between pages while they are read, so each is kept once, newest
 * first. If a page fails the whole look fails and the mark does not move, so
 * the next one asks again.
 */
export async function fetchAllChanged<T extends { id: string }>(
  readPage: (page: number) => Promise<{ data?: T[] | null } | null | undefined>,
  pageSize: number,
  maxPages = 60
): Promise<T[]> {
  const byId = new Map<string, T>();
  for (let page = 1; page <= maxPages; page += 1) {
    const rows = (await readPage(page))?.data ?? [];
    for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
    if (rows.length < pageSize) break;
  }
  return [...byId.values()];
}
