/**
 * @jest-environment node
 *
 * Real PDFium on a worker thread, on generated PDFs (no corpus files).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PdfiumDocument } from '../../ingestion/pdfium-document';
import { destroyPdfiumPool, pdfiumCall } from '../pool';

/** One page per entry: text, and optionally a w x h RGB image. */
function makePdf(pages: Array<{ text: string; image?: { w: number; h: number } }>): Buffer {
  const objs: string[] = [];
  const add = (body: string) => { objs.push(body); return objs.length; };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const p of pages) {
    let xobj = '';
    let draw = '';
    if (p.image) {
      const { w, h } = p.image;
      const pixels = Buffer.alloc(w * h * 3, 0x80).toString('latin1');
      const img = add(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${w * h * 3} >>\nstream\n${pixels}\nendstream`);
      xobj = ` /XObject << /Im1 ${img} 0 R >>`;
      draw = ` q ${w} 0 0 ${h} 72 400 cm /Im1 Do Q`;
    }
    const content = `BT /F1 14 Tf 72 720 Td (${p.text}) Tj ET${draw}`;
    const stream = add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >>${xobj} >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('PdfiumDocument (real PDFium worker)', () => {
  let dir: string;
  let file: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfium-test-'));
    file = path.join(dir, 'fixture.pdf');
    fs.writeFileSync(file, makePdf([
      { text: 'First page synthetic text' },
      { text: 'Second page with a picture', image: { w: 40, h: 20 } },
      { text: 'Third page' },
    ]));
  });

  afterAll(async () => {
    await destroyPdfiumPool();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads the page count', async () => {
    expect(await new PdfiumDocument(file).metadataAsync()).toEqual({ pageCount: 3 });
  });

  it('reads text per page, 1-indexed', async () => {
    const pages = await new PdfiumDocument(file).textPerPageAsync();
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(pages[0].text).toContain('First page synthetic text');
    expect(pages[1].text).toContain('Second page with a picture');
  });

  it('lists pages that hold images', async () => {
    expect(await new PdfiumDocument(file).documentAsync()).toEqual({ imagePages: [2] });
  });

  it('extracts embedded images as PNG buffers', async () => {
    const images = await new PdfiumDocument(file).imagesPerPageAsync();
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ page: 2, imageIndex: 0, width: 40, height: 20 });
    expect(Buffer.isBuffer(images[0].data)).toBe(true);
    expect(images[0].data.subarray(1, 4).toString('latin1')).toBe('PNG');
  });

  it('renders a page to PNG', async () => {
    const r = await pdfiumCall<{ width: number; height: number; data: Uint8Array }>('render', file, { page: 1, scale: 1 });
    expect(r.width).toBe(612);
    expect(Buffer.from(r.data).subarray(1, 4).toString('latin1')).toBe('PNG');
  });

  it('rejects a file that is not a PDF', async () => {
    const bad = path.join(dir, 'bad.pdf');
    fs.writeFileSync(bad, 'not a pdf');
    await expect(new PdfiumDocument(bad).metadataAsync()).rejects.toThrow();
  });

  it('runs jobs in parallel without mixing results', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => new PdfiumDocument(file).textPerPageAsync()));
    for (const r of results) expect(r[2].text).toContain('Third page');
  });
});
