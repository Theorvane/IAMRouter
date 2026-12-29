export interface AccountRoutedRow {
  readonly providerId: string;
}

/**
 * Stable O(n) round-robin across provider accounts. Rows for each account keep their
 * input order, and rounds are emitted in first-seen account order. Optional start
 * counts let a caller keep an already-attempted winner's account at later rounds.
 */
export function roundRobinByAccount<T extends AccountRoutedRow>(
  rows: readonly T[],
  startCounts?: ReadonlyMap<string, number>,
): T[] {
  const counts = new Map<string, number>(startCounts);
  const buckets: T[][] = [];
  for (const row of rows) {
    const occurrence = counts.get(row.providerId) ?? 0;
    counts.set(row.providerId, occurrence + 1);
    let bucket = buckets[occurrence];
    if (!bucket) {
      bucket = [];
      buckets[occurrence] = bucket;
    }
    bucket.push(row);
  }
  const ordered: T[] = [];
  for (const bucket of buckets) {
    if (!bucket) continue;
    for (const row of bucket) ordered.push(row);
  }
  return ordered;
}
