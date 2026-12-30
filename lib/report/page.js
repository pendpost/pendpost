// Runs inside the page of a report (lib/report-page.mjs), in the Studio, in the print page and while the
// PDF is made. It fills the sheets: each piece is measured, none is cut in two, and a part that goes on
// overleaf says its name and the heads of its columns again.
(() => {
  const O = window.REPORT; const $ = (s, e = document) => e.querySelector(s); const all = (s, e = document) => [...e.querySelectorAll(s)];
  const W = 794; const H = 1123; const out = $('#out');
  const tell = (m) => { if (window.parent !== window) window.parent.postMessage({ pendpostReport: O.id, ...m }, '*'); };
  const settled = (img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); }));
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };

  // A white logo would vanish on white paper: it gets a dark plate. One with its own ground stays as it is.
  function plate(img) {
    try {
      const c = canvas(96, 96 * img.naturalHeight / img.naturalWidth); const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height).data; let seen = 0; let light = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 60) { seen += 1; if ((d[i] * 2126 + d[i + 1] * 7152 + d[i + 2] * 722) / 1e4 > 215) light += 1; }
      return seen > 0 && seen < 0.97 * c.width * c.height && light / seen > 0.85;
    } catch { return false; }
  }
  // Pictures as large as they are printed, or ten photos make a file nobody can mail.
  function shrink(img) {
    try {
      const w = img.width * 2.5; const h = img.height * 2.5; const k = Math.max(w / img.naturalWidth, h / img.naturalHeight); if (!(k < 0.8)) return null;
      const c = canvas(w, h); const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high';
      g.drawImage(img, (c.width - img.naturalWidth * k) / 2, (c.height - img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k);
      img.src = c.toDataURL('image/jpeg', 0.88); return img.decode().catch(() => {});
    } catch { return null; }
  }

  let page; let box; let room; const pages = [];
  function open() {
    const full = !pages.length || O.logo === 'every';
    const wrap = document.createElement('div'); wrap.className = 'shw'; page = $('#sheet').content.firstElementChild.cloneNode(true);
    $(full ? '.rtop.sm' : '.rtop:not(.sm)', page).remove(); if (!pages.length) $('.rtop>span:last-child', page).textContent = '';
    wrap.append(page); out.append(wrap); pages.push(page); box = $('.in', page); room = H - box.offsetTop - 64;
  }
  const over = () => box.offsetHeight > room;
  // A paragraph of his that is longer than the room goes on overleaf. Returns the rest, or null if
  // nothing of it fits here.
  function cut(it) {
    const p = $('.rw', it); if (!p) return null; const text = [...p.textContent]; let lo = 0; let hi = text.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; p.textContent = text.slice(0, mid).join(''); if (over()) hi = mid - 1; else lo = mid; }
    let at = lo; while (at > 0 && at > lo - 60 && !/\s/.test(text[at - 1])) at -= 1; if (at <= lo - 60 || at <= 0) at = lo;
    if (lo < 60 || lo === text.length) { p.textContent = text.join(''); return null; }
    const rest = it.cloneNode(true); for (const x of all('.edw', rest)) x.remove(); $('.rw', rest).textContent = text.slice(at).join('').trimStart(); p.textContent = text.slice(0, at).join(''); return rest;
  }
  function fill() {
    open(); box.append(...$('#front').content.cloneNode(true).childNodes);
    for (const s of all('#src>section')) {
      const head = all(':scope>.first', s); const cont = all(':scope>.cont', s); const cols = $(':scope>.cols', s); const items = all(':scope>.it', s);
      const part = (first) => { const d = document.createElement('div'); d.className = 'pt1'; d.dataset.p = s.dataset.p; if (s.dataset.empty) d.dataset.empty = '1'; for (const x of first ? head : cont) d.append(...x.cloneNode(true).childNodes); if (cols) d.append(...cols.cloneNode(true).childNodes); d.style.paddingBottom = 0; return d; };
      let now = part(true); let empty = box.childNodes.length === 0; box.append(now);
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        now.append(it); let next = null; if (!i && items[1]) { next = items[1]; now.append(next); }
        const full = over(); if (next) next.remove();
        if (full && s.dataset.p === 'words') { const more = cut(it); if (more) { items.splice(i + 1, 0, more); empty = false; continue; } }
        if (!full || empty) { empty = false; continue; }
        if (!i) { now.remove(); it.remove(); } else it.remove();
        open(); now = part(!i); box.append(now); now.append(it); empty = false;
        if (s.dataset.p === 'words') { const more = over() && cut(it); if (more) items.splice(i + 1, 0, more); }
      }
      now.style.paddingBottom = '';
    }
    pages.forEach((p, i) => { $('.rfo span:last-child', p).textContent = O.page.replace('{a}', i + 1).replace('{b}', pages.length); p.setAttribute('aria-label', $('.rfo span:last-child', p).textContent); });
    $('#src').remove();
  }

  const EDGE = 12; // the shadow of a sheet, in the preview
  const phone = () => O.edit && document.documentElement.clientWidth < 600;
  function scale() {
    document.body.classList.toggle('phone', phone()); const w = document.documentElement.clientWidth - (O.edit && !phone() ? 2 * EDGE : 0);
    const s = Math.min(1, phone() ? (w - 50) / W : w / W);
    for (const p of pages) { p.style.transform = `scale(${s})`; p.parentElement.style.width = `${W * s}px`; p.parentElement.style.height = `${p.offsetHeight * s}px`; }
    tell({ kind: 'size', height: Math.ceil(out.getBoundingClientRect().bottom + window.scrollY) + 8 });
  }
  // In the Studio his words are a field and, on a phone, the buttons are large: the sheet grows by what
  // that takes, and the pages stay the ones of the PDF.
  function grow() {
    document.body.classList.remove('laying'); document.body.classList.toggle('phone', phone());
    for (const t of all('.edw')) { t.style.height = 'auto'; t.style.height = `${t.scrollHeight}px`; }
    for (const p of pages) { const i = $('.in', p); p.style.height = `${Math.max(H, i.offsetTop + i.offsetHeight + 64)}px`; }
    scale();
  }
  function live() {
    for (const b of all('[data-leave]')) b.addEventListener('click', () => tell({ kind: 'leave', part: b.dataset.leave }));
    for (const t of all('.edw')) t.addEventListener('input', () => { tell({ kind: 'words', text: t.value }); grow(); });
    if (O.edit) window.addEventListener('resize', grow);
    $('#again')?.addEventListener('click', () => window.print());
  }

  window.reportDone = (async () => {
    try { await Promise.all([document.fonts.load('400 14px Inter'), document.fonts.load('700 14px Inter')]); } catch { /* the system's own letters */ }
    const logo = $('#sheet').content.querySelector('.logo');
    if (logo) {
      const img = new Image(); img.src = logo.src; await settled(img);
      if (!img.naturalWidth) for (const x of all('.logo', $('#sheet').content)) x.replaceWith(Object.assign(document.createElement('b'), { className: 'big', textContent: O.name }));
      else for (const x of all('.logo', $('#sheet').content)) { if (img.naturalHeight < 56 && img.naturalWidth < 260) x.classList.add('up'); if (plate(img)) { const d = document.createElement('span'); d.className = 'plate'; x.replaceWith(d); d.append(x); } }
    }
    fill(); live(); if (O.edit) grow(); else scale();
    const pics = all('img.pic'); const wait = Promise.all(pics.map(async (i) => { await settled(i); if (!i.naturalWidth) { const d = $(`#nop-${i.dataset.net}`).content.firstElementChild.cloneNode(true); d.style.width = `${i.getAttribute('width')}px`; d.style.height = `${i.getAttribute('height')}px`; i.replaceWith(d); } else if (O.shrink) await shrink(i); }));
    await Promise.race([wait, new Promise((r) => { setTimeout(r, 15000); })]);
    await Promise.all(all('.logo').map((i) => (i.decode ? i.decode().catch(() => {}) : null)));
    tell({ kind: 'ready', pages: pages.length });
    if (O.print) setTimeout(() => window.print(), 100);
    return pages.length;
  })();
})();
