/**
 * PDFium worker thread (task 61-03). Loaded by src/lib/pdfium/pool.ts with
 * worker_threads, so PDFium's synchronous WebAssembly calls never block the
 * server's event loop. Plain ESM on purpose: it is not bundled by Next.js and
 * is copied into the Docker image as-is (see Dockerfile).
 *
 * Protocol: { id, op, file, scale? } -> { id, ok } | { id, error: { message, code } }
 * Each request loads the document, does one job and destroys it, so WASM memory
 * is returned after every call.
 */
import { parentPort } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { PDFiumLibrary } from '@hyzyla/pdfium';
import sharp from 'sharp';

const libraryPromise = PDFiumLibrary.init();

/** PNG-encode a raw bitmap; PDFium gives 1 (gray), 3 or 4 bytes per pixel. */
async function toPng({ data, width, height }) {
  const channels = Math.round(data.length / (width * height));
  if (![1, 2, 3, 4].includes(channels)) throw new Error(`unexpected bitmap: ${data.length} bytes for ${width}x${height}`);
  return new Uint8Array(await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels } }).png().toBuffer());
}

const ops = {
  async info(doc) {
    return { pageCount: doc.getPageCount() };
  },
  async text(doc) {
    const pages = [];
    for (const page of doc.pages()) {
      pages.push({ page: page.number + 1, text: page.getText() });
      page.close();
    }
    return pages;
  },
  async imagePages(doc) {
    const imagePages = [];
    for (const page of doc.pages()) {
      for (const object of page.objects()) {
        if (object.type === 'image') { imagePages.push(page.number + 1); break; }
      }
      page.close();
    }
    return { imagePages };
  },
  async images(doc) {
    const images = [];
    for (const page of doc.pages()) {
      let imageIndex = 0;
      for (const object of page.objects()) {
        if (object.type !== 'image') continue;
        try {
          const r = await object.render({ render: toPng });
          // r.width/height are the image's own pixel size.
          images.push({ page: page.number + 1, imageIndex, width: r.width, height: r.height, data: r.data });
        } catch {
          // An image PDFium cannot decode is skipped, as pdfdown did.
        }
        imageIndex++;
      }
      page.close();
    }
    return images;
  },
  async render(doc, { page: pageNumber, scale = 2 }) {
    const page = doc.getPage(pageNumber - 1);
    try {
      const r = await page.render({ scale, render: toPng });
      return { width: r.width, height: r.height, data: r.data };
    } finally {
      page.close();
    }
  },
};

parentPort.on('message', async (msg) => {
  const { id, op, file } = msg;
  try {
    if (!ops[op]) throw new Error(`unknown op ${op}`);
    const library = await libraryPromise;
    const doc = await library.loadDocument(await readFile(file));
    let result;
    try { result = await ops[op](doc, msg); } finally { doc.destroy(); }
    const transfer = [];
    const collect = (x) => { if (x?.data instanceof Uint8Array) transfer.push(x.data.buffer); };
    Array.isArray(result) ? result.forEach(collect) : collect(result);
    parentPort.postMessage({ id, ok: result }, transfer);
  } catch (err) {
    parentPort.postMessage({ id, error: { message: err?.message ?? String(err), code: err?.code } });
  }
});
