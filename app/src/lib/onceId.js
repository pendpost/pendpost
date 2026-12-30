// The id of one write on many posts. The same write sent again, after an answer that got lost, has the
// same id, and the engine then says what it did the first time instead of doing it twice. An undo
// forgets the ids: after it the same change is a new one.
const ids = new Map();
export function onceId(key) {
  if (!ids.has(key)) ids.set(key, [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join(''));
  return ids.get(key);
}
export const forgetIds = () => ids.clear();
