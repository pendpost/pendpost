// Draws the pages of a PDF from the library (pdf.js, Apache-2.0, fixed version in package.json). A
// PDF comes from outside: only its pages are painted into a canvas. No script, form, link or
// attachment in it is run or opened, and nothing it names is loaded. pdf.js itself is loaded only when
// the first PDF is shown.
/* global __PDFJS_BASE__ */
const SLOW_MS = 20_000;
let loading = null;
const lib = () => {
  loading ||= import('pdfjs-dist/legacy/build/pdf.min.mjs').then((m) => {
    m.GlobalWorkerOptions.workerSrc = `${__PDFJS_BASE__}pdf.worker.js`;
    return m;
  }).catch((err) => { loading = null; throw err; });
  return loading;
};
// A PDF that keeps the reader busy for ever is stopped, not waited for.
const within = (promise, stop) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => { stop(); reject(new Error('pdf_slow')); }, SLOW_MS); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

// { pages, draw(canvas, page, width), close() }
export async function openPdf(url) {
  const { getDocument } = await lib();
  const task = getDocument({
    url,
    wasmUrl: `${__PDFJS_BASE__}wasm/`,
    standardFontDataUrl: `${__PDFJS_BASE__}fonts/`,
    useWorkerFetch: false,
    enableXfa: false,
    isEvalSupported: false,
    maxImageSize: 64 * 1024 * 1024,
    // Only the pages somebody looks at are read, not all of up to 100 MB.
    disableAutoFetch: true,
    disableStream: true,
  });
  const close = () => { task.destroy().catch(() => {}); };
  // A locked PDF is refused on upload; one that is locked all the same is never asked about.
  task.onPassword = () => close();
  const doc = await within(task.promise, close);
  let running = null;
  return {
    pages: doc.numPages,
    async draw(canvas, number, width) {
      running?.cancel();
      const page = await within(doc.getPage(number), close);
      const full = page.getViewport({ scale: 1 });
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      // A page may name any size: never more than 4,096 points on a side.
      const scale = Math.min((width * dpr) / full.width, 4096 / full.width, 4096 / full.height);
      const viewport = page.getViewport({ scale });
      const paper = document.createElement('canvas');
      paper.width = Math.max(1, Math.floor(viewport.width));
      paper.height = Math.max(1, Math.floor(viewport.height));
      const job = page.render({ canvas: paper, viewport, annotationMode: 0 });
      running = job;
      await within(job.promise, () => { job.cancel(); close(); });
      if (running !== job) return;
      canvas.width = paper.width;
      canvas.height = paper.height;
      canvas.getContext('2d').drawImage(paper, 0, 0);
      page.cleanup();
    },
    close,
  };
}
