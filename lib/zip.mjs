// zip.mjs - write one zip file from texts and files on disk, without a dependency. Pictures and videos
// are compressed already, so they are stored as they are; sizes over 4 GB use zip64.
import fs from 'node:fs';
import zlib from 'node:zlib';

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crcOf = zlib.crc32 || ((buf, seed = 0) => { let c = ~seed >>> 0; for (const b of buf) c = TABLE[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; });
const MAX = 0xffffffff;

const dosTime = (d) => ({ time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });

// entries: [{ name, text } | { name, file, gone() }]. `text` may be a function, asked when its turn comes
// (null leaves it out); a file that is no longer there is left out after calling gone(). `onBytes(n)` reports progress; `signal` stops it.
export async function writeZip(target, entries, { onBytes = null, signal = null } = {}) {
  const out = await fs.promises.open(target, 'wx', 0o600);
  let at = 0;
  const done = [];
  const put = async (buf) => { let o = 0; while (o < buf.length) { const { bytesWritten } = await out.write(buf, o, buf.length - o, at + o); o += bytesWritten; } at += buf.length; };
  const { time, date } = dosTime(new Date());
  const local = (e) => {
    const b = Buffer.alloc(30);
    b.writeUInt32LE(0x04034b50, 0); b.writeUInt16LE(45, 4); b.writeUInt16LE(0x0800, 6); b.writeUInt16LE(e.method, 8); b.writeUInt16LE(time, 10); b.writeUInt16LE(date, 12);
    b.writeUInt32LE(e.crc, 14); b.writeUInt32LE(MAX, 18); b.writeUInt32LE(MAX, 22); b.writeUInt16LE(e.name.length, 26); b.writeUInt16LE(20, 28);
    const x = Buffer.alloc(20);
    x.writeUInt16LE(1, 0); x.writeUInt16LE(16, 2); x.writeBigUInt64LE(BigInt(e.size), 4); x.writeBigUInt64LE(BigInt(e.packed), 12);
    return Buffer.concat([b, e.name, x]);
  };
  try {
    for (const src of entries) {
      signal?.throwIfAborted();
      const e = { name: Buffer.from(src.name, 'utf8'), at, crc: 0, size: 0, packed: 0, method: 0 };
      if (src.file === undefined) {
        const text = typeof src.text === 'function' ? src.text() : src.text;
        if (text === null) continue;
        const raw = Buffer.from(text, 'utf8');
        const packed = zlib.deflateRawSync(raw);
        Object.assign(e, { crc: crcOf(raw), size: raw.length, packed: packed.length, method: 8 });
        await put(local(e)); await put(packed);
      } else {
        let from;
        try { from = await fs.promises.open(src.file, 'r'); } catch (err) { if (err.code === 'ENOENT' && src.gone) { src.gone(); continue; } throw err; }
        await put(local(e));
        for await (const chunk of from.createReadStream({ highWaterMark: 1 << 20, signal: signal || undefined })) {
          e.crc = crcOf(chunk, e.crc); e.size += chunk.length;
          await put(chunk); onBytes?.(chunk.length);
        }
        e.packed = e.size;
        // The header again, now that the size and the checksum are known.
        const h = local(e);
        await out.write(h, 0, h.length, e.at);
      }
      done.push(e);
    }
    const start = at;
    for (const e of done) {
      const b = Buffer.alloc(46);
      b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(45, 4); b.writeUInt16LE(45, 6); b.writeUInt16LE(0x0800, 8); b.writeUInt16LE(e.method, 10); b.writeUInt16LE(time, 12); b.writeUInt16LE(date, 14);
      b.writeUInt32LE(e.crc, 16); b.writeUInt32LE(MAX, 20); b.writeUInt32LE(MAX, 24); b.writeUInt16LE(e.name.length, 28); b.writeUInt16LE(28, 30); b.writeUInt32LE(MAX, 42);
      const x = Buffer.alloc(28);
      x.writeUInt16LE(1, 0); x.writeUInt16LE(24, 2); x.writeBigUInt64LE(BigInt(e.size), 4); x.writeBigUInt64LE(BigInt(e.packed), 12); x.writeBigUInt64LE(BigInt(e.at), 20);
      await put(Buffer.concat([b, e.name, x]));
    }
    const size = at - start;
    const z = Buffer.alloc(56 + 20 + 22);
    z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14); z.writeBigUInt64LE(BigInt(done.length), 24); z.writeBigUInt64LE(BigInt(done.length), 32); z.writeBigUInt64LE(BigInt(size), 40); z.writeBigUInt64LE(BigInt(start), 48);
    z.writeUInt32LE(0x07064b50, 56); z.writeBigUInt64LE(BigInt(at), 64); z.writeUInt32LE(1, 72);
    z.writeUInt32LE(0x06054b50, 76); z.writeUInt16LE(Math.min(done.length, 0xffff), 84); z.writeUInt16LE(Math.min(done.length, 0xffff), 86); z.writeUInt32LE(size > MAX ? MAX : size, 88); z.writeUInt32LE(MAX, 92);
    await put(z);
    await out.sync();
  } finally { await out.close(); }
  return { bytes: at };
}
