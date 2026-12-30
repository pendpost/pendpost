// "14:45", "1445", "9", "9.30", "2:45 pm" -> { h, m }, anything else -> null.
export function parseClock(text) {
  const m = String(text).trim().toLowerCase().match(/^(\d{1,2})(?:[:.h ]?(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  return h < 24 && min < 60 ? { h, m: min } : null;
}
