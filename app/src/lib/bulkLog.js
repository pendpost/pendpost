// Activity holds one row per campaign for an import, a change of many posts and their undo; the owner
// did ONE thing. This makes one row of them, and an undo becomes a mark at what it took back.
const BACK = { import: 'import-undo', 'text-change': 'text-change-undo' };
const BULK = new Set([...Object.keys(BACK), ...Object.values(BACK)]);
export const UNDO_DAYS = 30;

export const isBulkRow = (e) => Boolean(e?.bulkId) && BULK.has(e.action);
export const canUndo = (e, now = Date.now()) => Object.hasOwn(BACK, e.action) && !e.undone && now - Date.parse(e.ts) < UNDO_DAYS * 86_400_000;

// rows: newest first, as Activity has them. A change undone and an undo pressed again are one mark.
export function mergeBulk(rows) {
  if (!rows.some(isBulkRow)) return rows;
  const at = (e, action = e.action) => `${e.clientId || ''} ${action} ${e.bulkId}`;
  const sums = new Map();
  for (const e of rows) {
    if (!isBulkRow(e)) continue;
    const s = sums.get(at(e));
    if (s) { s.posts += e.posts || 0; s.cost += e.cost || 0; } else sums.set(at(e), { ...e, posts: e.posts || 0, cost: e.cost || 0 });
  }
  // What the newest undo of each campaign left for later: a newer change held it, or it was going out.
  const open = new Map(); const seen = new Set();
  for (const e of rows) {
    const first = isBulkRow(e) && Object.keys(BACK).find((k) => BACK[k] === e.action);
    const one = first && `${at(e)} ${e.campaign}`;
    if (!first || seen.has(one)) continue;
    seen.add(one);
    open.set(at(e), (open.get(at(e)) || 0) + (e.open || 0));
  }
  const made = new Set();
  return rows.flatMap((e) => {
    if (!isBulkRow(e)) return [e];
    const key = at(e);
    if (made.has(key)) return [];
    made.add(key);
    const first = Object.keys(BACK).find((k) => BACK[k] === e.action);
    if (first) return sums.has(at(e, first)) ? [] : [sums.get(key)];
    const back = at(e, BACK[e.action]);
    return [{ ...sums.get(key), undone: sums.has(back) && !open.get(back) }];
  });
}
