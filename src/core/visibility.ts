/**
 * Customer-ticket visibility: the app can read every promise, but a viewer may only see the
 * customers whose issues they can browse. Hidden rows are reduced to a count, never shown.
 */

type Keyed =
  | { customerIssueKey: string }
  | { promise: { customerIssueKey: string } }
  | { record: { customerIssueKey: string } };

function keyOf(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const o = item as Record<string, unknown>;
  if (typeof o.customerIssueKey === 'string') return o.customerIssueKey;
  for (const inner of [o.promise, o.record]) {
    if (inner && typeof inner === 'object' && typeof (inner as Record<string, unknown>).customerIssueKey === 'string') {
      return (inner as Record<string, string>).customerIssueKey;
    }
  }
  return null;
}

/**
 * Split items into those the viewer may see and a count of the rest. Accepts promise records,
 * `{ promise }` rows (impact) and `{ record }` rows (panel/ledger). Fails closed: an item with
 * no customer key, or a predicate that throws, counts as restricted.
 */
export function partitionByVisibility<T extends Keyed>(
  items: T[],
  isVisible: (customerIssueKey: string) => boolean,
): { visible: T[]; restrictedCount: number } {
  const visible: T[] = [];
  let restrictedCount = 0;
  for (const item of items) {
    const key = keyOf(item);
    let ok = false;
    try {
      ok = key !== null && isVisible(key) === true;
    } catch {
      ok = false;
    }
    if (ok) visible.push(item);
    else restrictedCount++;
  }
  return { visible, restrictedCount };
}
