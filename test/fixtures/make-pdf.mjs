// make-pdf.mjs - small PDFs for the tests, written by hand: plain, or with its objects packed into a
// stream (what most programs write today). `extra` goes into the catalog, `trailer` into the trailer.
import zlib from 'node:zlib';

export function makePdf(pages = 1, { packed = false, extra = '', trailer = '', cut = 0 } = {}) {
  const kids = Array.from({ length: pages }, (_, i) => 10 + i);
  const objs = [[1, `<< /Type /Catalog /Pages 2 0 R ${extra} >>`], [2, `<< /Type /Pages /Count ${pages} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`], ...kids.map((k) => [k, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 375] /Contents 5 0 R /Resources << >> >>'])];
  const draw = '0.2 0.4 0.8 rg 40 40 220 295 re f';
  let out = '%PDF-1.7\n';
  const at = new Map();
  const put = (n, body) => { at.set(n, out.length); out += `${n} 0 obj\n${body}\nendobj\n`; };
  put(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  const last = Math.max(...kids, 6) + 1;
  if (!packed) {
    for (const [n, body] of objs) put(n, body);
    const xref = out.length;
    out += `xref\n0 1\n0000000000 65535 f \n${[...at].map(([n, o]) => `${n} 1\n${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${last} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
    const b = Buffer.from(out, 'latin1');
    return cut ? b.subarray(0, b.length - cut) : b;
  }
  let head = ''; let body = '';
  for (const [n, o] of objs) { head += `${n} ${body.length} `; body += `${o} `; }
  const zip = zlib.deflateSync(Buffer.from(head + body, 'latin1')).toString('latin1');
  put(6, `<< /Type /ObjStm /N ${objs.length} /First ${head.length} /Filter /FlateDecode /Length ${zip.length} >>\nstream\n${zip}\nendstream`);
  const xref = out.length;
  const rows = [[xref, 1]];
  const table = Buffer.alloc((last + 1) * 7);
  const row = (n, type, a, b) => { table[n * 7] = type; table.writeUInt32BE(a, n * 7 + 1); table.writeUInt16BE(b, n * 7 + 5); };
  for (const [n, o] of at) row(n, 1, o, 0);
  objs.forEach(([n], i) => row(n, 2, 6, i));
  row(last, 1, rows[0][0], 0);
  out += `${last} 0 obj\n<< /Type /XRef /Size ${last + 1} /W [1 4 2] /Root 1 0 R ${trailer} /Length ${table.length} >>\nstream\n${table.toString('latin1')}\nendstream\nendobj\nstartxref\n${xref}\n%%EOF\n`;
  const b = Buffer.from(out, 'latin1');
  return cut ? b.subarray(0, b.length - cut) : b;
}
