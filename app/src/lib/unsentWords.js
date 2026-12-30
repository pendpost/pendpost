// His words for a report on their way to pendpost. A window that is closed while he types cannot wait for
// the answer, so until it came they also lie in the browser and go out when the page is opened again.
const KEY = 'pendpost.report.unsent';
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const write = (all) => { try { if (Object.keys(all).length) localStorage.setItem(KEY, JSON.stringify(all)); else localStorage.removeItem(KEY); } catch { /* no storage: they still go out while the window is open */ } };
const id = (w) => `${w.client}|${w.key}`;

export const keepUnsent = (words) => write({ ...read(), [id(words)]: words });
// Sent. What he typed since then stays.
export const dropUnsent = (words) => { const all = read(); if (all[id(words)]?.text === words.text) { delete all[id(words)]; write(all); } };
export const unsentWords = () => Object.values(read()).filter((w) => w && typeof w.text === 'string' && w.client && w.key);
