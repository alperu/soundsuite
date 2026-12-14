#!/usr/bin/env node
/**
 * PDF smoke test — run INSIDE the built runtime image (Dockerfile) so the
 * build fails when the server cannot read or render a PDF. Task 61-01.
 *
 * On 2026-12-14 the image built and started while every server-side pdfjs
 * call failed (missing pdf.worker.mjs; main build needing Promise.try on
 * Node 22) and pdftoppm was not installed. Each failure was swallowed by a
 * fallback and documents indexed with no text. This script exercises the same
 * three paths the ingestion pipeline uses, on a generated one-page PDF (no
 * real document), and exits non-zero if any of them fails.
 *
 * Usage: node scripts/pdf-smoke.mjs   (from the app root)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SENTENCE = 'Sound Suite smoke test 4711';

/** Smallest valid one-page PDF with SENTENCE in Helvetica, xref offsets computed. */
function makePdf(text) {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const failures = [];
const check = async (name, fn) => {
  try { const detail = await fn(); console.log(`[pdf-smoke] ok   ${name}${detail ? ` (${detail})` : ''}`); }
  catch (e) { failures.push(name); console.error(`[pdf-smoke] FAIL ${name}: ${e instanceof Error ? e.message : JSON.stringify(e)}`); }
};

const dir = mkdtempSync(path.join(tmpdir(), 'pdf-smoke-'));
const pdfPath = path.join(dir, 'smoke.pdf');
const pdf = makePdf(SENTENCE);
writeFileSync(pdfPath, pdf);

// 1. pdfjs — the build the server imports (legacy: the main build needs Node 24+).
await check('pdfjs-dist/legacy text', async () => {
  if (typeof globalThis.DOMMatrix === 'undefined') {
    globalThis.DOMMatrix = class { a = 1; b = 0; c = 0; d = 1; e = 0; f = 0; multiplySelf() { return this; } inverse() { return this; } };
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerPort = null;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf) }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  const text = tc.items.map((i) => i.str).join('');
  await doc.destroy();
  if (!text.includes(SENTENCE)) throw new Error(`text was ${JSON.stringify(text)}`);
  return `${text.length} chars`;
});

// 2. pdftoppm — first choice for rendering pages for OCR.
await check('pdftoppm render', () => {
  execFileSync('pdftoppm', ['-png', '-r', '50', '-f', '1', '-l', '1', '-singlefile', pdfPath, path.join(dir, 'page')]);
  const size = statSync(path.join(dir, 'page.png')).size;
  if (size < 200) throw new Error(`PNG only ${size} bytes`);
  return `${size} bytes`;
});

// 3. PDFium worker — first-pass text, images and page render (task 61-03).
// Runs the real worker file the app uses, so a missing .wasm, worker file or
// sharp binding fails the build.
const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'native-workers', 'pdfium-worker.mjs');
async function pdfiumOp(op, extra = {}) {
  const { Worker } = await import('node:worker_threads');
  const worker = new Worker(workerPath);
  try {
    return await new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.on('message', (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.ok)));
      worker.postMessage({ id: 1, op, file: pdfPath, ...extra });
    });
  } finally {
    await worker.terminate();
  }
}
await check('PDFium text', async () => {
  const pages = await pdfiumOp('text');
  const text = pages.map((p) => p.text).join('');
  if (!text.includes(SENTENCE)) throw new Error(`text was ${JSON.stringify(text)}`);
  return `${pages.length} page(s)`;
});
await check('PDFium render', async () => {
  const r = await pdfiumOp('render', { page: 1, scale: 0.5 });
  const png = Buffer.from(r.data);
  if (png.subarray(1, 4).toString('latin1') !== 'PNG') throw new Error('not a PNG');
  return `${r.width}x${r.height}, ${png.length} bytes`;
});

rmSync(dir, { recursive: true, force: true });
if (failures.length) {
  console.error(`[pdf-smoke] ${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('[pdf-smoke] all checks passed');
