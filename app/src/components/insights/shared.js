// The Studio's own pieces under the names this folder uses, and the word for a format.
export { Segmented } from '../ui.jsx';
export const TYPE_WORD = (t, type) => { if (!type) return ''; const key = `type.${type}`; const v = t(key); return v === key ? type : v; };
