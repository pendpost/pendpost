// Vite plugin: ships the parts of pdf.js that it loads by name while it reads a PDF (its worker, the
// picture decoders, the standard fonts) under assets/pdfjs-<version>/, with their licences. The
// fixed version stands in package.json; nothing is ever loaded from the internet.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node_modules', 'pdfjs-dist');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const BASE = `assets/pdfjs-${version}/`;

// name in the app -> file in the package. The worker is named .js: lib/static.mjs serves that as a script.
export function pdfjsFiles() {
  const files = { 'pdf.worker.js': 'legacy/build/pdf.worker.min.mjs', 'LICENSE.txt': 'LICENSE' };
  for (const f of fs.readdirSync(path.join(ROOT, 'wasm'))) if (/^(jbig2|openjpeg|qcms|LICENSE)/.test(f) && !/QUICKJS|nowasm/.test(f)) files[`wasm/${f}`] = `wasm/${f}`;
  for (const f of fs.readdirSync(path.join(ROOT, 'standard_fonts'))) files[`fonts/${f}`] = `standard_fonts/${f}`;
  return files;
}

export default function pdfjsAssets() {
  return {
    name: 'pendpost-pdfjs-assets',
    config: () => ({ define: { __PDFJS_BASE__: JSON.stringify(`/${BASE}`) } }),
    generateBundle() {
      for (const [name, from] of Object.entries(pdfjsFiles())) this.emitFile({ type: 'asset', fileName: BASE + name, source: fs.readFileSync(path.join(ROOT, from)) });
    },
    configureServer(server) {
      const files = pdfjsFiles();
      server.middlewares.use((req, res, next) => {
        const url = String(req.url || '').split('?')[0];
        const from = url.startsWith(`/${BASE}`) ? files[url.slice(BASE.length + 1)] : null;
        if (!from) { next(); return; }
        res.setHeader('Content-Type', url.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        fs.createReadStream(path.join(ROOT, from)).pipe(res);
      });
    },
  };
}
