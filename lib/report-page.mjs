// report-page.mjs - the paper of a report, one page of HTML for all three: the preview in the Studio
// (`edit`), the print page of a browser (`print`) and the PDF (lib/report-file.mjs). Everything it needs
// is in it: letters, marks, style and the script that fills the sheets (lib/report/). It says only what
// reportFor() said, in the words of lib/report-words.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeRoot } from './context.mjs';
import { slugOf } from './export.mjs';
import { loadPlanStore } from './plans.mjs';
import { REPORT_PARTS } from './report-settings.mjs';
import { nameOf, wordsFor } from './report-words.mjs';

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'report');
const kept = new Map();
const own = (name, form = 'utf8') => { if (!kept.has(name)) kept.set(name, fs.readFileSync(path.join(HERE, name), form)); return kept.get(name); };
const COLOUR = { instagram: '#E4405F', facebook: '#1877F2', linkedin: '#0A66C2', youtube: '#FF0000', x: '#18181b', mastodon: '#6364FF', gbp: '#4285F4', pinterest: '#E60023', reddit: '#FF4500', telegram: '#229ED9', bluesky: '#1185FE' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mark = (p, size) => `<svg class="mk" width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" style="color:${COLOUR[p] || '#52525b'}" aria-hidden="true">${JSON.parse(own('marks.json')).marks[p] || ''}</svg>`;
const icon = (d, size, width = 2.4) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const UP = icon('m5 12 7-7 7 7M12 19V5', 13); const DOWN = icon('M12 5v14M19 12l-7 7-7-7', 13); const CROSS = icon('M18 6 6 18M6 6l12 12', 18, 2);

// How a colour stands against white paper, 1 to 21.
export function onPaper(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}
// The client's colour fills areas. A line needs 3 to 1, and no text ever takes it.
function coloursOf(report) {
  const c = report.settings.colour === 'client' && report.project.accent ? report.project.accent : '#27272a'; const k = onPaper(c);
  return `--ca:${c};--cl:${k >= 3 ? c : '#27272a'};--edge:${k >= 3 ? 'none' : 'inset 0 0 0 1px rgba(24,24,27,.45)'}`;
}

// The picture of a post: its cover, or itself. A video without a cover has none.
const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
// Only files that lie in this project: an agent can write any path into a post.
function pictures() {
  const by = new Map(); const home = fs.realpathSync(activeRoot()) + path.sep;
  const ours = (f) => { try { return fs.realpathSync(f).startsWith(home); } catch { return false; } };
  for (const c of loadPlanStore().campaigns) for (const p of c.posts || []) {
    const cover = p.cover?.exists ? path.resolve(activeRoot(), p.cover.path) : null; const m = p.media || {};
    const beside = !cover && m.cover ? path.resolve(activeRoot(), new URL(m.cover, 'http://x').searchParams.get('p') || '') : null;
    const file = [cover, beside, m.path, m.items?.[0]?.path].find((f) => f && IMAGE.test(f) && ours(f));
    if (file) by.set(`${c.id}/${p.id}`, file);
  }
  return (p) => by.get(`${p.campaign}/${p.id}`) || null;
}
// Only files of this project's data, by the address the Studio already serves.
const served = (clientId) => (file) => { const rel = path.relative(activeRoot(), file); return `/media?p=${encodeURIComponent(rel)}&clientId=${encodeURIComponent(clientId)}`; };

// The followers of a period as a line with a scale of its own. Broken where a day was not read or
// another account begins; nothing is drawn across.
function followerLine(f, w) {
  const width = 250; const height = 38; const known = f.days.filter((d) => d.count !== null);
  const lo = Math.min(...known.map((d) => d.count)); const hi = Math.max(...known.map((d) => d.count)); const pad = Math.max((hi - lo) * 0.15, f.rounded || 0, 3);
  const x = (i) => 4 + (width - 10) * i / Math.max(1, f.days.length - 1); const y = (v) => 5 + (height - 8) * (1 - (v - lo + pad) / (hi - lo + 2 * pad));
  const runs = []; let run = null; let last = null;
  f.days.forEach((d, i) => { if (d.count === null) { run = null; return; } if (!run || last !== d.account) { run = []; runs.push(run); } last = d.account; run.push([x(i), y(d.count)]); });
  const holes = []; f.days.forEach((d, i) => { if (d.count !== null) return; const h = holes.at(-1); if (h && h[1] === i - 1) h[1] = i; else holes.push([i, i]); });
  const id = `g-${f.platform}`; const end = runs.at(-1).at(-1);
  return `<svg class="cs" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${nameOf(f.platform)}: ${w.span(f.first.day, f.last.day)}, ${w.to(w.n(f.first.count), w.n(f.last.count))}`)}"><defs><pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="gap" x1="0" x2="0" y1="0" y2="6"/></pattern></defs>${
    holes.map(([a, b]) => { const l = Math.max(4, x(a - 0.5)); const r = Math.min(width - 6, x(b + 0.5)); return `<rect x="${l.toFixed(1)}" y="5" width="${Math.max(2, r - l).toFixed(1)}" height="${height - 8}" fill="url(#${id})"/>`; }).join('')}${
    runs.map((r) => (r.length > 1 ? `<path class="ln" d="M${r.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join('L')}"/>` : `<circle class="dot" cx="${r[0][0].toFixed(1)}" cy="${r[0][1].toFixed(1)}" r="3"/>`)).join('')}<circle class="dot" cx="${end[0].toFixed(1)}" cy="${end[1].toFixed(1)}" r="4"/></svg>`;
}

function change(o, w) {
  if (o.state !== 'up' && o.state !== 'down') return `<span class="ch">${esc(w.stateOf(o))}</span>`;
  const up = o.state === 'up'; return `<span class="ch ${up ? 'up' : 'dn'}">${up ? UP : DOWN}${esc(w[`${up ? 'more' : 'less'}${o.perDay ? 'PerDay' : ''}`](w.n(Math.abs(o.percent))))}</span>`;
}
function followerChange(f, w) {
  if (f.state === 'under_step') return `<span class="ch">${esc(w.fol.under_step(w.n(f.rounded)))}</span>`;
  if (f.state !== 'up' && f.state !== 'down') return `<span class="ch">${esc(w.fol[f.state])}</span>`;
  const up = f.state === 'up'; return `<span class="ch ${up ? 'up' : 'dn'}">${up ? UP : DOWN}${esc(w.fol[up ? 'more' : 'fewer'](w.n(Math.abs(f.change))))}</span>`;
}

const net = (p) => `<span class="rn">${mark(p, 17)}<b>${esc(nameOf(p))}</b></span>`;
const heading = (text, under = '') => `<h2 class="rh">${esc(text)}${under ? `<span>${esc(under)}</span>` : ''}</h2>`;
const postsOf = (n, w) => w.posts(n, w.n(n));

function sentence(report, w) {
  const s = report.parts.sum;
  if (!s.posts) return report.other.length ? w.tidy(w.onlyOther(postsOf(report.other.reduce((k, o) => k + o.posts, 0), w), w.list(report.other.map((o) => nameOf(o.platform))))) : w.none(w.during(report.from, report.to));
  const posts = postsOf(s.posts, w); const head = s.networks.length === 1 ? w.onNet(posts, nameOf(s.networks[0])) : w.onNets(posts, w.n(s.networks.length));
  const one = s.networks.length === 1 && ['up', 'down', 'same'].find((k) => s[k].length === 1); if (one) return w.tidy(`${head} ${w.compared(w.alone[one])}`);
  const said = ['up', 'down', 'same'].filter((k) => s[k].length).map((k) => w[k](w.list(s[k].map((n) => (n.metric === 'reactions' ? w.byReactions(nameOf(n.platform)) : nameOf(n.platform))))));
  return w.tidy(`${head} ${said.length ? w.compared(said.join(', ')) : s.zero ? w.zero : s.before ? w.few : s.earlier ? w.gap : w.first}`);
}

// Many empty lines are one, or they would fill pages with nothing.
const printed = (words) => (words || '').replace(/\n[^\S\n]*(?:\n[^\S\n]*)+\n/g, '\n\n');
// Each part: { key, head, cols?, items }. An item is never cut in two.
function partsOf(report, w, { edit, src }) {
  const { parts } = report; const out = []; const put = (key, head, items, cols = '') => out.push({ key, head, items, cols });
  const has = report.count > 0;
  if ('words' in parts) {
    // In the Studio the field stands where the words are printed. The sheets are filled with the words
    // themselves (page.js), so the pages end where they end in the PDF.
    if (edit) { const said = printed(parts.words).split('\n').map((l) => (parts.words ? `<p class="rw pw" dir="auto">${esc(l)}</p>` : '')); put('words', '', [`<textarea class="edw" rows="3" maxlength="2000" dir="auto" aria-label="${esc(edit.words)}" placeholder="${esc(edit.hint)}">\n${esc(parts.words)}</textarea>${said[0]}`, ...said.slice(1)]); }
    else if (parts.words) put('words', '', printed(parts.words).split('\n').map((l) => `<p class="rw" dir="auto">${esc(l)}</p>`));
  }
  if ('sum' in parts) put('sum', '', [`<p class="rs">${esc(sentence(report, w))}</p>`]);
  if (parts.networks?.length && has) {
    // Nothing before at all: no words about it in every line, the sentence above says it once.
    const was = parts.networks.some((n) => n.postsBefore);
    const row = (n) => {
      if (n.off && n.typical === null && n.before === null) return `<div class="rr r1">${net(n.platform)}<span><b>${w.n(n.posts)}</b></span><span class="w2"><small>${esc(w.xOff)}</small></span></div>`;
      const max = Math.max(n.typical || 0, n.before || 0, 1); const room = Math.max(62, 16 + 8 * w.n(max).length); const none = n.typical === null && n.before === null;
      const bar = (v, k) => (v === null ? '' : `<span class="rb"><i class="${k}" style="width:calc((100% - ${room}px)*${Math.max(0.01, v / max).toFixed(4)})"></i><b>${w.n(v)}</b></span>`);
      return `<div class="rr r1">${net(n.platform)}<span><b>${w.n(n.posts)}</b><small>${[...(was ? [`${w.before} ${w.n(n.postsBefore)}`] : []), ...w.missingOf(n)].map(esc).join('<br>')}</small></span><span>${none ? `<small>${esc(w.stateOf(n))}</small>` : bar(n.typical, 'q1') + bar(n.before, 'q0')}</span><span>${none ? '' : `${was ? change(n, w) : ''}<small>${esc(w.metric[n.metric])}</small>`}</span></div>`;
    };
    put('networks', `${heading(w.part.networks, w.under.networks({ days: report.afterDays }))}<div class="rlg"><span class="rleg"><i class="q1"></i>${esc(w.span(report.from, report.to))}</span>${was ? `<span class="rleg"><i class="q0"></i>${esc(`${w.before}: ${w.span(report.before.from, report.before.to)}`)}</span>` : ''}</div>`,
      parts.networks.map(row), `<div class="rr r1 rhd"><span></span><span>${esc(w.cols.posts)}</span><span></span><span>${was ? esc(w.cols.change) : ''}</span></div>`);
  }
  if ('followers' in parts) {
    // A network whose first count came after this period says nothing about it, so it has a line only when
    // no other network has a number either.
    const counted = (parts.followers || []).some((f) => f.state !== 'unknown');
    const list = (parts.followers || []).filter((f) => !(f.state === 'unknown' && (!f.since || (counted && f.why === 'before_first'))));
    const row = (f) => {
      if (f.state === 'unknown') return `<div class="rr r2">${net(f.platform)}<span></span><span class="w2"><small>${esc(w.tidy(f.why === 'before_first' ? w.fol.since(w.day(f.since)) : w.fol.unread))}</small></span></div>`;
      const cut = [f.first.day > report.from || f.last.day < f.days.at(-1).day ? w.span(f.first.day, f.last.day) : '', f.missing ? w.fol.missing(f.missing) : ''].filter(Boolean).join(', ');
      return `<div class="rr r2">${net(f.platform)}<span><b>${esc(f.rounded ? w.fol.about(w.n(f.count)) : w.n(f.count))}</b></span><span>${followerLine(f, w)}</span><span>${followerChange(f, w)}${cut ? `<small>${esc(cut)}</small>` : ''}</span></div>`;
    };
    put('followers', heading(w.part.followers, w.span(report.from, report.to)), list.length ? list.map(row) : [`<p class="rp">${esc(w.fol.none)}</p>`]);
  }
  if (parts.best && has) {
    const metric = (p) => p.main;
    const value = (p) => `<b>${w.n(p[metric(p)].after)}</b> ${esc(w.metric[metric(p)])}<small>${esc(w.ratio(p[metric(p)].times))}</small>`;
    const about = (p) => `<small class="rm">${mark(p.platform, 12)}${esc([nameOf(p.platform), w.day(p.day), p.deletedThere ? w.deleted : ''].filter(Boolean).join(', '))}</small>`;
    const pic = (p, a, b) => { const s = src(p); return s ? `<img class="pic" src="${esc(s)}" width="${a}" height="${b}" alt="" data-net="${p.platform}">` : `<span class="pic nop" style="width:${a}px;height:${b}px">${mark(p.platform, 22)}</span>`; };
    const l = parts.best; const title = (p) => `<b class="rt" dir="auto">${esc(p.title || p.id)}</b>`;
    if (l.length) put('best', heading(w.part.best, w.under.best), [`<div class="rc">${l.slice(0, 3).map((p) => `<div>${pic(p, 214, 150)}${title(p)}${about(p)}<span class="rv">${value(p)}</span></div>`).join('')}</div>`, ...l.slice(3).map((p) => `<div class="rr r3">${pic(p, 54, 40)}<span>${title(p)}${about(p)}</span><span class="rv">${value(p)}</span></div>`)]);
    else put('best', heading(w.part.best), [`<p class="rp">${esc(!report.counted ? w.tooYoung : report.noTypical ? w.noTypical : w.tooFew)}</p>`]);
  }
  if (parts.worked && has) {
    const { format, hour } = parts.worked; const row = (k, v, o) => `<div class="rr r4"><span>${esc(k)}</span><b>${esc(v)}</b><span>${esc(w.ratio(o.times))}<small>${esc(postsOf(o.posts, w))}</small></span></div>`;
    const l = [format && row(w.format, w.formats[format.key] || format.key, format), hour && row(w.hour, w.hours(hour.key % 24, (hour.key % 24) + 1), hour)].filter(Boolean);
    put('worked', heading(w.part.worked), l.length ? l : [`<p class="rp">${esc(w.noBest)}</p>`]);
  }
  if (parts.came) {
    const row = (c) => `<div class="rr r5">${net(c.platform)}<span>${c.now === undefined ? `<small>${esc(w.stateOf(c))}</small>` : `<b>${w.n(c.now)}</b> ${esc(w.metric[c.metric])}`}</span><span>${c.before === undefined ? '' : `<small>${esc(`${w.before} ${w.n(c.before)}`)}</small>`}</span><span>${c.now === undefined ? '' : change(c, w)}</span></div>`;
    put('came', heading(w.part.came, w.under.came), parts.came.length ? parts.came.map(row) : [`<p class="rp">${esc(w.noCame)}</p>`]);
  }
  if (parts.posts && has) {
    const v = (o) => (o.after !== null ? w.n(o.after) : `<small>${esc(w.whyOf(o))}</small>`);
    put('posts', heading(w.part.posts, postsOf(parts.posts.length, w)), parts.posts.map((p) => `<div class="rr r6"><span>${esc(w.day(p.day))}</span>${mark(p.platform, 14)}<span class="r2l" dir="auto">${esc(p.title || p.id)}</span><span>${v(p.views)}</span><span>${v(p.reactions)}</span></div>`),
      `<div class="rr r6 rhd"><span>${esc(w.cols.date)}</span><span></span><span>${esc(w.cols.post)}</span><span>${esc(w.cols.views)}</span><span>${esc(w.cols.reactions)}</span></div>`);
  }
  if (out.length) { const l = report.notes.map(w.noteOf); if (l.length) out.push({ key: 'how', small: true, head: `<h2 class="rh rhs">${esc(w.how)}</h2>`, items: [l.map((x) => `<div class="li">${esc(x)}</div>`).join('')], cols: '' }); }
  return out;
}

// `edit`: for the Studio, with { id, language (of the Studio), dark }. `print`: the page of a browser.
// `file`: for the PDF, pictures by their place on the disk.
export function reportPage(report, { language, edit = null, print = false, file = null } = {}) {
  const w = wordsFor(report, language); const ui = edit ? wordsFor(report, edit.language) : null;
  const at = file || served(report.project.id); const pic = pictures(); const src = (p) => { const f = pic(p); return f ? at(f) : null; };
  const blocks = partsOf(report, w, { edit: ui ? ui.edit : null, src });
  const leave = (k) => (ui && Object.hasOwn(REPORT_PARTS, k) ? `<span class="edb"><button type="button" class="edx" data-leave="${k}" title="${esc(ui.edit.leave(ui.part[k]))}" aria-label="${esc(ui.edit.leave(ui.part[k]))}">${CROSS}</button></span>` : '');
  const section = (b) => `<section data-p="${b.key}"${b.key === 'words' && !report.parts.words ? ' data-empty="1"' : ''}><div class="first">${leave(b.key)}${b.head}</div><div class="cont">${b.head ? `<h2 class="rh rhs">${esc(b.small ? w.how : w.part[b.key])}<span>${esc(w.continued)}</span></h2>` : ''}</div>${b.cols ? `<div class="cols">${b.cols}</div>` : ''}${b.items.map((i) => `<div class="it">${i}</div>`).join('')}</section>`;
  const name = esc(report.project.name); const big = `<b class="big">${name}</b>`;
  const logo = report.project.logo ? `<img class="logo" src="${esc(at(path.resolve(activeRoot(), 'data', 'media', report.project.logo)))}" alt="${name}">` : big;
  const span = w.span(report.from, report.to); const options = { id: edit?.id || null, edit: Boolean(edit), print, shrink: Boolean(file), logo: report.settings.logo, name: report.project.name, page: w.page('{a}', '{b}') };
  const nets = [...new Set((report.parts.best || []).map((p) => p.platform))];
  return `<!doctype html><html lang="${w.lang === 'de' ? 'de-CH' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(print ? w.fileName(slugOf(report.project)) : `${report.project.name}, ${w.title}`)}</title><style>@font-face{font-family:Inter;font-weight:100 900;src:url(data:font/woff2;base64,${own('inter.woff2', 'base64')}) format("woff2")}${own('page.css')}</style></head>
<body class="${edit ? 'laying ' : ''}${edit?.dark ? 'dark' : ''}${edit ? ' ed' : ' alone'}" style="${coloursOf(report)}">${print ? `<div class="bar"><span>${esc(w.print.hint)}</span><button type="button" id="again">${esc(w.print.again)}</button></div>` : ''}<main id="out"></main><div id="src">${blocks.map(section).join('')}</div>
<template id="front"><div class="rf"><h1>${esc(w.title)}</h1><p>${esc(w.tidy(`${w.social}, ${report.running ? w.still(w.day(report.to)) : span}`))}</p></div>${blocks.length ? '' : `<p class="rp">${esc(report.empty ? w.nothing : w.none(w.during(report.from, report.to)))}</p>`}</template>
<template id="sheet"><article class="sheet"><header class="rtop">${logo}<span>${esc(w.title)}</span></header><header class="rtop sm"><span class="rnm">${name}</span><span>${esc(w.title)}</span></header><div class="in"></div><footer class="rfo"><span>${name}, ${esc(w.title)}</span><span></span></footer></article></template>
${nets.map((p) => `<template id="nop-${p}"><span class="pic nop">${mark(p, 22)}</span></template>`).join('')}
<script>window.REPORT=${JSON.stringify(options).replace(/</g, '\\u003c')};${own('page.js')}</script></body></html>`;
}
