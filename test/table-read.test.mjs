#!/usr/bin/env node
// A file from outside: every separator, encoding and Excel spelling that must come in right, and the
// files that must not hurt (lib/table-read.mjs, lib/import-table.mjs).
import assert from 'node:assert';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); console.log(`  ok - ${m}`); pass += 1; };
const { readTable, writeXlsx, zipOf, TABLE_MAX_BYTES } = await import('../lib/table-read.mjs');
const { headScore, readHead, readWhen, settledOrder, TEMPLATE_COLUMNS } = await import('../lib/import-table.mjs');
const read = (x, o = {}) => readTable(Buffer.isBuffer(x) ? x : Buffer.from(x), { score: headScore, ...o });
const texts = (r) => r.rows.map((x) => x.cells);

// --- separators, quotes, line ends
for (const [sep, name] of [[',', 'comma'], [';', 'semicolon'], ['\t', 'tab']]) {
  const r = read(['Date', 'Network', 'Text'].join(sep) + '\r\n' + ['04.01.2027', 'X', `"One${sep} ""two""\nthree"`].join(sep));
  ok(r.ok && r.how.separator === sep && r.rows.length === 2 && r.rows[1].cells[2] === `One${sep} "two"\nthree`, `${name}: found by itself, a quoted cell keeps its separator, quotes and line break`);
}
ok(read('Date;Network;Text\n1,5;X;a, b, c, d').how.separator === ';', 'commas inside the text do not win over the semicolon');
ok(read('Date,Network,Text\r1,X,old Mac\r2,X,line ends').rows.length === 3, 'old Mac line ends');
ok(read('Date,Network,Text\n1,X,"never closed\nand more').ok !== undefined, 'a quote that never closes is an answer, not a crash');
ok(read('Date,Network,Text\n\n,,\n1,X,a').rows.at(-1).n === 4, 'empty rows are left out and the row numbers stay those of the file');

// --- encodings
const de = 'Datum;Netzwerk;Text\n04.01.2027;X;Schöne Grüsse für Zürich «heute»';
ok(texts(read(de))[1][2].includes('Zürich') && texts(read(`\ufeff${de}`))[0][0] === 'Datum', 'UTF-8, with and without its mark');
const latin = read(Buffer.from(de, 'latin1'));
ok(latin.how.encoding === 'windows-1252' && texts(latin)[1][2].includes('Schöne Grüsse'), 'Windows, as Excel saves it');
const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(de, 'utf16le')]);
ok(read(utf16).how.encoding === 'utf-16le' && texts(read(utf16))[1][2].includes('Grüsse'), 'UTF-16');
ok(texts(read(Buffer.from(de, 'latin1'), { encoding: 'macintosh' }))[1][2].includes('Grüsse') === false, 'his own choice of encoding is taken as it is');

// --- Excel
const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const book = (sheet, { shared = '', styles = '', wb = '', extra = [], sheets = '<sheet name="A" sheetId="1" r:id="rId1"/>' } = {}) => zipOf([
  ['xl/workbook.xml', `<workbook ${ns}>${wb}<sheets>${sheets}</sheets></workbook>`],
  ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
  ...(shared ? [['xl/sharedStrings.xml', `<sst ${ns}>${shared}</sst>`]] : []),
  ...(styles ? [['xl/styles.xml', `<styleSheet ${ns}>${styles}</styleSheet>`]] : []),
  ['xl/worksheets/sheet1.xml', `<worksheet ${ns}><sheetData>${sheet}</sheetData></worksheet>`], ...extra,
]);
const s = (r, t) => `<c r="${r}" t="inlineStr"><is><t>${t}</t></is></c>`;
const HEAD = `<row r="1">${s('A1', 'Date')}${s('B1', 'Network')}${s('C1', 'Text')}</row>`;
const round = read(writeXlsx([['Date', 'Network', 'Text'], ['04.01.2027', 'X', 'Ünï <b>&amp; "q"\nsecond 😀']]));
ok(round.ok && round.how.kind === 'xlsx' && round.rows[1].cells[2] === 'Ünï <b>&amp; "q"\nsecond 😀', 'what pendpost writes it reads, sign for sign');
const styles = '<numFmts><numFmt numFmtId="170" formatCode="dd/mm/yyyy hh:mm"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="20"/></cellXfs>';
const x1 = read(book(`${HEAD}<row r="3"><c r="A3" s="2"><v>46391.5</v></c><c r="B3" t="s"><v>0</v></c><c r="C3" t="s"><v>1</v></c></row><row r="4"><c r="A4" s="1"><v>46392</v></c><c r="C4" t="e"><v>#NAME?</v></c></row>`, { styles, shared: '<si><t>X</t></si><si><r><t>Two </t></r><r><t>runs</t></r><rPh><t>no</t></rPh></si>' }));
ok(x1.rows[1].n === 3 && x1.rows[1].cells[2] === 'Two runs' && x1.rows[1].cells[1] === 'X', 'shared texts in several runs, and a gap in the row numbers');
ok(/^2027-01-04[T ]12:00/.test(x1.rows[1].cells[0]) && /^2027-01-05/.test(x1.rows[2].cells[0]), `a date cell comes as a date, not as 46391 (${x1.rows[1].cells[0]}, ${x1.rows[2].cells[0]})`);
ok(x1.rows[2].cells[1] === '' && x1.rows[2].cells[2] === '#NAME?', 'a cell that is not there is empty, a broken formula says so');
const f = read(book(`${HEAD}<row r="2">${s('A2', '1')}${s('B2', 'X')}<c r="C2" t="str"><f>HYPERLINK("https://x.example")</f><v>shown</v></c></row>`));
ok(f.rows[1].cells[2] === 'shown', 'of a formula only the shown value is read, it is never run');
const hidden = read(book('<row r="1"><c r="A1"><v>1</v></c></row>', { sheets: '<sheet name="H" sheetId="1" state="hidden" r:id="rId1"/><sheet name="V" sheetId="2" r:id="rId2"/>', extra: [['xl/worksheets/sheet2.xml', `<worksheet ${ns}><sheetData>${HEAD}<row r="2">${s('A2', '1')}${s('B2', 'X')}${s('C2', 'visible')}</row></sheetData></worksheet>`], ['xl/vbaProject.bin', 'macro']] }));
ok(hidden.rows[1].cells[2] === 'visible', 'the first sheet he can see is read; a macro in the file is not looked at');

// --- files that must not hurt
const code = (b, o) => { const r = read(b, o); return r.ok ? 'ok' : r.code; };
const t0 = Date.now();
ok(code(book(`${HEAD}<row r="2">${s('A2', ' '.repeat(60 * 1024 * 1024))}</row>`)) === 'too_large' && Date.now() - t0 < 5000, 'a small file that unpacks to 60 MB is stopped');
ok(code(book(HEAD, { wb: '' , extra: [] }).subarray(0, 300)) === 'unreadable', 'a file cut in half');
const evil = zipOf([['xl/workbook.xml', `<!DOCTYPE w [<!ENTITY a "aaaa"><!ENTITY x SYSTEM "file:///etc/passwd">]><workbook ${ns}><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`], ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>'], ['xl/worksheets/sheet1.xml', `<worksheet ${ns}><sheetData>${HEAD}</sheetData></worksheet>`]]);
ok(code(evil) === 'unreadable', 'a file that declares its own entities is refused');
const outside = read(book(HEAD, { extra: [['xl/externalLinks/externalLink1.xml', '<x/>']] }).toString('latin1').length ? book(`${HEAD}<row r="2">${s('A2', '1')}${s('B2', 'X')}${s('C2', '&xxe;&#65;')}</row>`) : '');
ok(/A$/.test(outside.rows[1].cells[2]), 'an unknown entity stays text');
ok(code(zipOf([['word/document.xml', '<x/>']])) !== 'ok', 'a Word file');
ok(code(Buffer.from('d0cf11e0a1b11ae100000000', 'hex')) === 'old_excel', 'an old or locked Excel file');
ok(code(Buffer.alloc(TABLE_MAX_BYTES + 1, 97)) === 'too_large' && code('') === 'empty' && code('   \n\n') === 'empty', 'too large, and empty');
ok(['unreadable', 'empty'].includes(code(Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919) % 256)))), 'noise');
const wide = read(`${'a,'.repeat(5000)}\n1`);
ok(wide.ok === false || wide.rows[0].cells.length <= 101, 'thousands of columns are cut');
const t1 = Date.now();
read(`Date,Network,Text\n${'"'.repeat(2_000_000)}`); read('<'.repeat(2_000_000)); read(book(`${HEAD}${'<'.repeat(500_000)}`)); read(book(`${HEAD}<row r="999999999"><c r="ZZZZZZZZ9"><v>1</v></c></row>`));
ok(Date.now() - t1 < 8000, `odd files take no long time (${Date.now() - t1} ms)`);

// --- the head
ok(readHead(TEMPLATE_COLUMNS.en).missing.length === 0 && readHead(TEMPLATE_COLUMNS.de).missing.length === 0, 'both templates are complete');
ok(readHead([' DATE ', 'networks', 'text']).missing.length === 0 || readHead([' DATE ', 'network', 'text']).missing.length === 0, 'capitals and spaces do not matter');

// --- dates
const kind = (d, t = '', o = null) => readWhen(d, t, o).kind;
for (const [d, t, k] of [['04.01.2027', '09:00', 'clock'], ['2027-01-04', '09:00', 'clock'], ['4. Januar 2027', '9 Uhr', 'clock'], ['January 4, 2027', '9 am', 'clock'], ['2027-01-04T09:00:00Z', '', 'at'], ['04.01.2027', '', 'day'], ['', '', 'none'], ['03/04/2027', '09:00', 'order'], ['25/04/2027', '', 'day'], ['31.02.2027', '', 'bad'], ['04.01.27', '25:00', 'bad'], ['', '09:00', 'bad'], ['soon', '', 'bad']]) ok(kind(d, t) === k, `"${d}" "${t}" is ${k}`);
ok(readWhen('03/04/2027', '', 'day').m === 4 && readWhen('03/04/2027', '', 'month').m === 3, 'his answer decides which number is the month');
ok(settledOrder(['03/04/2027', '25/04/2027']) === 'day' && settledOrder(['03/04/2027', '04/25/2027']) === 'month' && !settledOrder(['25/04/2027', '04/25/2027']), 'a column settles itself only without a contradiction');
console.log(`\n${pass} checks passed`);
