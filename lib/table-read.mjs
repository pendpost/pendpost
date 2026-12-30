// table-read.mjs - the bytes of a table file -> its rows (docs/ux/s3-bulk-frame.md, engine rules 2 and 7).
//
// A table comes from outside. So: a cap on the file, on its rows and on the UNPACKED size of an Excel
// file, and nothing in it is ever run or followed. A formula gives the result Excel stored, macros and
// outside references are never opened. Pure: no disk, no network, no config.
import zlib from 'node:zlib';

export const TABLE_MAX_BYTES = 3_000_000;
export const TABLE_MAX_ROWS = 500;
const XLSX_MAX_PART = 24 * 1024 * 1024; // one unpacked part of an Excel file
const XLSX_MAX_TOTAL = 40 * 1024 * 1024; // all parts that are read
const MAX_COLS = 100;
const MAX_CELL = 100_000;

const fail = (code, params = {}) => ({ ok: false, code, params });

// readTable(buffer, { name, encoding, separator, headers }) ->
//   { ok, rows: [{ n, cells }], how: { kind: 'csv'|'xlsx', encoding, separator } } or { ok: false, code, params }
// n is the row number a spreadsheet shows. `score(cells)` says how well a first line fits, to settle the separator.
export function readTable(buf, { name = '', encoding = null, separator = null, score = () => 0 } = {}) {
  if (!Buffer.isBuffer(buf)) return fail('unreadable');
  if (buf.length > TABLE_MAX_BYTES) return fail('too_large', { max: TABLE_MAX_BYTES });
  if (!buf.length) return fail('empty');
  const zip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
  if (/\.numbers$/i.test(name)) return fail('numbers');
  if (buf.length > 8 && buf.readUInt32BE(0) === 0xd0cf11e0) return fail('old_excel'); // .xls, or an .xlsx with a password
  let out;
  try { out = zip ? readXlsx(buf) : readText(buf, { encoding, separator, score }); } catch (err) { return fail(err.table || 'unreadable', err.params); }
  if (!out.rows.length) return fail('empty');
  if (out.rows.length - 1 > TABLE_MAX_ROWS) return fail('too_many_rows', { max: TABLE_MAX_ROWS, rows: out.rows.length - 1 });
  return { ok: true, ...out };
}
const stop = (code, params) => Object.assign(new Error(code), { table: code, params });

// ---------- text files ----------

export const ENCODINGS = Object.freeze(['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'macintosh']);
export const SEPARATORS = Object.freeze([',', ';', '\t']);

const LETTERS = /[äöüÄÖÜéèêëàâçîïôûùñáíóúãõåøæßœ]/g;
const GERMAN_QUOTES = /[«»„“”’–…€]/g;
// How much a one-byte text looks like people wrote it: known letters inside words, against signs
// that only come from the wrong table.
function readsWell(s) {
  const all = (s.match(/[^\u0000-\u007f]/g) || []).length;
  const good = (s.match(LETTERS) || []).length;
  return good * 2 + (s.match(GERMAN_QUOTES) || []).length - (all - good);
}

export function decodeText(buf, wanted = null) {
  const text = (enc, from = 0) => ({ encoding: enc, text: new TextDecoder(enc).decode(buf.subarray(from)).replace(/^\ufeff/, '') });
  if (wanted && ENCODINGS.includes(wanted)) return text(wanted);
  if (buf[0] === 0xff && buf[1] === 0xfe) return text('utf-16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return text('utf-16be');
  // UTF-16 without its mark: every other byte of plain letters is zero.
  const head = buf.subarray(0, 400);
  let even = 0; let odd = 0;
  for (let i = 0; i < head.length; i += 1) if (head[i] === 0) { if (i % 2) odd += 1; else even += 1; }
  if (odd > head.length / 5 && !even) return text('utf-16le');
  if (even > head.length / 5 && !odd) return text('utf-16be');
  if (even || odd) throw stop('unreadable'); // a program, a picture: no table
  try { return { encoding: 'utf-8', text: new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\ufeff/, '') }; } catch { /* one byte per letter */ }
  const [win, mac] = [text('windows-1252'), text('macintosh')];
  return readsWell(mac.text) > readsWell(win.text) ? mac : win;
}

// One reader for all three separators: quoted cells with separators, line breaks and doubled quotes
// in them, and line ends of Windows, Unix and the old Mac. An open quote takes the rest as its text.
// `limit` ends it after that many lines with something in them.
export function parseCells(s, sep, limit = Infinity) {
  const rows = [];
  let n = 1; let cells = []; let c = ''; let quoted = false; let was = false;
  const endCell = () => { if (cells.length < MAX_COLS) cells.push(c.slice(0, MAX_CELL)); c = ''; was = false; };
  const endRow = () => { endCell(); if (cells.some((x) => x.trim())) rows.push({ n, cells }); cells = []; n += 1; };
  for (let i = 0; i < s.length && rows.length < limit; i += 1) {
    const k = s[i];
    if (quoted) {
      if (k !== '"') c += k;
      else if (s[i + 1] === '"') { c += '"'; i += 1; } else quoted = false;
    } else if (k === '"' && !c.trim() && !was) { quoted = true; was = true; c = ''; }
    else if (k === sep) endCell();
    else if (k === '\n' || k === '\r') { if (k === '\r' && s[i + 1] === '\n') i += 1; endRow(); }
    else c += k;
  }
  if ((c || cells.length) && rows.length < limit) endRow();
  return rows;
}

function readText(buf, { encoding, separator, score }) {
  const d = decodeText(buf, encoding);
  let s = d.text;
  if (s.includes('\u0000')) throw stop('unreadable');
  // Excel's own first line "sep=;" names the separator and is no row.
  const own = /^"?sep=(.)"?(?:\r\n|\r|\n)/i.exec(s);
  if (own) s = s.slice(own[0].length);
  const first = SEPARATORS.map((sep) => ({ sep, row: parseCells(s, sep, 1)[0]?.cells || [] }));
  const best = first.map((f) => ({ ...f, fit: score(f.row) })).sort((a, b) => b.fit - a.fit || b.row.length - a.row.length)[0];
  const sep = SEPARATORS.includes(separator) ? separator : own && SEPARATORS.includes(own[1]) ? own[1] : best.sep;
  const rows = parseCells(s, sep);
  if (own) for (const r of rows) r.n += 1;
  return { rows, how: { kind: 'csv', encoding: d.encoding, separator: sep } };
}

// ---------- Excel files (.xlsx): a zip with XML in it ----------

function zipParts(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw stop('unreadable');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const parts = new Map();
  for (let i = 0; i < count && at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; i += 1) {
    const [nameLen, extraLen, noteLen] = [buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32)];
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    let [packed, local] = [buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 42)];
    // zip64: the sizes stand in the extra field, in this order, only those that did not fit.
    if (packed === 0xffffffff || local === 0xffffffff || buf.readUInt32LE(at + 24) === 0xffffffff) {
      let x = at + 46 + nameLen;
      const stopAt = Math.min(x + extraLen, buf.length);
      while (x + 4 <= stopAt) {
        const [id, len] = [buf.readUInt16LE(x), buf.readUInt16LE(x + 2)];
        if (id === 1 && x + 4 + len <= stopAt) {
          let y = x + 4;
          const next = () => { const v = y + 8 <= x + 4 + len ? Number(buf.readBigUInt64LE(y)) : NaN; y += 8; return v; };
          if (buf.readUInt32LE(at + 24) === 0xffffffff) next();
          if (packed === 0xffffffff) packed = next();
          if (local === 0xffffffff) local = next();
          break;
        }
        x += 4 + len;
      }
    }
    if (!parts.has(name)) parts.set(name, { packed, local, method: buf.readUInt16LE(at + 10), locked: (buf.readUInt16LE(at + 8) & 1) === 1 });
    at += 46 + nameLen + extraLen + noteLen;
  }
  let total = 0;
  return {
    has: (name) => parts.has(name),
    read(name) {
      const p = parts.get(name);
      if (!p) return null;
      if (p.locked) throw stop('old_excel');
      if (!(p.local >= 0 && p.local + 30 <= buf.length) || buf.readUInt32LE(p.local) !== 0x04034b50) throw stop('unreadable');
      const from = p.local + 30 + buf.readUInt16LE(p.local + 26) + buf.readUInt16LE(p.local + 28);
      if (!(p.packed >= 0 && from + p.packed <= buf.length)) throw stop('unreadable');
      const raw = buf.subarray(from, from + p.packed);
      const room = Math.min(XLSX_MAX_PART, XLSX_MAX_TOTAL - total);
      let out;
      if (p.method === 0) out = raw;
      else if (p.method === 8) {
        // maxOutputLength stops a small file that unpacks to gigabytes, whatever size it claims.
        try { out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, room) }); } catch (err) { throw stop(err.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'unreadable', { max: TABLE_MAX_BYTES }); }
      } else throw stop('unreadable');
      if (out.length > room) throw stop('too_large', { max: TABLE_MAX_BYTES });
      total += out.length;
      return out.toString('utf8').replace(/^\ufeff/, '');
    },
  };
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) => (s.includes('&') ? s.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (m, hex, dec, word) => {
  if (word) return NAMED[word.toLowerCase()];
  const cp = parseInt(hex || dec, hex ? 16 : 10);
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
}) : s);
// Excel writes a control character as _x000D_.
const plain = (s) => unescape(s).replace(/_x([\dA-F]{4})_/g, (m, h) => (h === '000D' ? '' : String.fromCharCode(parseInt(h, 16)))).replace(/\r\n?/g, '\n');

// A walk over the tags, once from front to back, so no file can make it slow. A document type
// (the door to outside references) ends it.
function walk(xml, { open = () => {}, close = () => {}, text = () => {} }) {
  let at = 0;
  while (at < xml.length) {
    const lt = xml.indexOf('<', at);
    if (lt < 0) { text(xml.slice(at)); return; }
    if (lt > at) text(xml.slice(at, lt));
    if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt); if (e < 0) return; at = e + 3; continue; }
    if (xml.startsWith('<![CDATA[', lt)) { const e = xml.indexOf(']]>', lt); if (e < 0) return; text(xml.slice(lt + 9, e).replace(/&/g, '&amp;')); at = e + 3; continue; }
    if (xml.startsWith('<!', lt)) throw stop('unreadable');
    const gt = xml.indexOf('>', lt);
    if (gt < 0) return;
    at = gt + 1;
    if (xml[lt + 1] === '?') continue;
    const end = xml[lt + 1] === '/';
    const self = xml[gt - 1] === '/';
    const inner = xml.slice(lt + (end ? 2 : 1), self ? gt - 1 : gt);
    const sp = inner.search(/\s/);
    const tag = (sp < 0 ? inner : inner.slice(0, sp)).replace(/^.*:/, '');
    if (end) { close(tag); continue; }
    open(tag, sp < 0 ? '' : inner.slice(sp));
    if (self) close(tag);
  }
}
const attr = (attrs, name) => { const m = new RegExp(`(?:^|[\\s:])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs); return m ? unescape(m[1] ?? m[2]) : null; };

const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const isDateFormat = (code) => /[ymdhs]/i.test(String(code || '').replace(/"[^"]*"|\\.|\[(?![hms]+\])[^\]]*\]|_.|\*./gi, '').replace(/general/gi, ''));
const two = (n) => String(n).padStart(2, '0');
// Excel counts days since 1900 (or 1904). A whole number is a day, a fraction the time of day.
function dateText(v, since1904) {
  const minutes = Math.round((v % 1) * 1440);
  const time = `${two(Math.floor((minutes % 1440) / 60))}:${two(minutes % 60)}`;
  if (v < 1) return minutes >= 1440 ? '00:00' : time;
  let days = Math.floor(v) + (minutes >= 1440 ? 1 : 0) + (since1904 ? 1462 : 0);
  if (days < 60) days += 1; // the 29.2.1900 that never was
  const d = new Date(Date.UTC(1899, 11, 30) + days * 86_400_000);
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() > 9999) return String(v);
  const day = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
  return minutes % 1440 ? `${day} ${time}` : day;
}
const column = (ref) => { let c = 0; for (const ch of /^[A-Z]*/i.exec(ref || '')[0].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64; return c - 1; };

function readXlsx(buf) {
  const zip = zipParts(buf);
  const book = zip.read('xl/workbook.xml');
  if (!book) throw stop(zip.has('Index/Document.iwa') || zip.has('Index.zip') ? 'numbers' : 'unreadable');
  let since1904 = false;
  const sheets = [];
  walk(book, { open: (tag, a) => {
    if (tag === 'workbookPr') since1904 = /^(1|true)$/.test(attr(a, 'date1904') || '');
    if (tag === 'sheet') sheets.push({ id: attr(a, 'id'), hidden: /hidden/i.test(attr(a, 'state') || '') });
  } });
  const target = new Map();
  walk(zip.read('xl/_rels/workbook.xml.rels') || '', { open: (tag, a) => {
    if (tag === 'Relationship' && !/^external$/i.test(attr(a, 'TargetMode') || '')) target.set(attr(a, 'Id'), attr(a, 'Target') || '');
  } });
  const sheet = sheets.find((s) => !s.hidden) || sheets[0];
  const to = target.get(sheet?.id) || 'worksheets/sheet1.xml';
  const xml = zip.read(to.startsWith('/') ? to.slice(1) : `xl/${to.replace(/^\.\//, '')}`);
  if (!xml) throw stop('unreadable');

  const formats = new Map(); const dateStyle = [];
  let inXfs = false;
  walk(zip.read('xl/styles.xml') || '', {
    open: (tag, a) => {
      if (tag === 'numFmt') formats.set(Number(attr(a, 'numFmtId')), attr(a, 'formatCode'));
      if (tag === 'cellXfs') inXfs = true;
      if (tag === 'xf' && inXfs) { const id = Number(attr(a, 'numFmtId')); dateStyle.push(formats.has(id) ? isDateFormat(formats.get(id)) : DATE_IDS.has(id)); }
    },
    close: (tag) => { if (tag === 'cellXfs') inXfs = false; },
  });

  const shared = [];
  let part = null; let reading = false; let phonetic = 0;
  walk(zip.read('xl/sharedStrings.xml') || '', {
    open: (tag) => { if (tag === 'si') part = ''; else if (tag === 'rPh') phonetic += 1; else if (tag === 't') reading = true; },
    text: (s) => { if (reading && !phonetic && part !== null) part += s; },
    close: (tag) => { if (tag === 't') reading = false; else if (tag === 'rPh') phonetic -= 1; else if (tag === 'si') { shared.push(plain(part || '').slice(0, MAX_CELL)); part = null; } },
  });

  const rows = [];
  let n = 0; let cells = null; let cell = null; let col = 0; let where = null; let hush = 0;
  walk(xml, {
    open: (tag, a) => {
      if (tag === 'row') { n = Number(attr(a, 'r')) || n + 1; cells = []; col = 0; }
      else if (tag === 'c' && cells) {
        const ref = attr(a, 'r');
        if (ref) col = column(ref);
        cell = { col, type: attr(a, 't') || 'n', style: Number(attr(a, 's')) || 0, v: '', is: '' };
        col += 1;
      } else if (tag === 'v' && cell) where = 'v';
      else if (tag === 'rPh') hush += 1;
      else if (tag === 't' && cell) where = 'is';
    },
    text: (s) => { if (cell && where && !hush) cell[where] += s; },
    close: (tag) => {
      if (tag === 'v' || tag === 't') where = null;
      else if (tag === 'rPh') hush -= 1;
      else if (tag === 'c' && cell) {
        const { type } = cell;
        let v;
        if (type === 's') v = shared[Number(cell.v)] ?? '';
        else if (type === 'inlineStr') v = plain(cell.is);
        else if (type === 'b') v = cell.v.trim() === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'n' && cell.v.trim() && dateStyle[cell.style] && Number(cell.v) >= 0) v = dateText(Number(cell.v), since1904);
        else if (type === 'd') v = cell.v.trim();
        else v = plain(cell.v);
        if (cell.col >= 0 && cell.col < MAX_COLS) cells[cell.col] = v.slice(0, MAX_CELL);
        cell = null;
      } else if (tag === 'row' && cells) {
        const full = Array.from(cells, (x) => x ?? '');
        if (full.some((x) => x.trim())) rows.push({ n, cells: full });
        cells = null;
        // Enough to say that there are too many. A sheet can name a million rows.
        if (rows.length > 50_000) throw stop('too_many_rows', { max: TABLE_MAX_ROWS, rows: rows.length - 1 });
      }
    },
  });
  return { rows, how: { kind: 'xlsx', encoding: null, separator: null } };
}

// ---------- the template ----------

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const CRC = Uint32Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export function zipOf(files) {
  const body = []; const list = []; let at = 0;
  for (const [name, text] of files) {
    const [nm, raw] = [Buffer.from(name), Buffer.from(text)];
    const packed = zlib.deflateRawSync(raw);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(0x5a21, 12);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    body.push(h, nm, packed); list.push(c, nm);
    at += 30 + nm.length + packed.length;
  }
  const dir = Buffer.concat(list);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(dir.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...body, dir, e]);
}

// A small Excel file with one sheet: texts only, the first row bold and fixed. widths in characters.
export function writeXlsx(rows, { sheet = 'Posts', widths = [] } = {}) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const letter = (i) => String.fromCharCode(65 + i);
  // Style 2 is the text format "@", so Excel leaves dates and times as they are typed.
  const cells = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, k) => `<c r="${letter(k)}${i + 1}" s="${i ? 2 : 1}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`).join('')}</row>`).join('');
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" style="2" customWidth="1"/>`).join('');
  return zipOf([
    ['[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ['_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${esc(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${cells}</sheetData></worksheet>`],
  ]);
}
