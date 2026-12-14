import { pdfiumCall } from '../pdfium/pool';

/**
 * One PDF read through PDFium on a worker thread. Replaces pdfdown's PdfDown
 * class with the same four async methods PDFParser uses, so the parser's
 * caching and fallback logic is unchanged (task 61-03). Results are kept on
 * the instance: the parser asks for metadata many times per document.
 */
export interface PdfiumPageText { page: number; text: string }
export interface PdfiumPageImage { page: number; imageIndex: number; width: number; height: number; data: Buffer }

export class PdfiumDocument {
  private meta?: Promise<{ pageCount: number }>;
  private text?: Promise<PdfiumPageText[]>;
  private images?: Promise<PdfiumPageImage[]>;
  private imagePages?: Promise<{ imagePages: number[] }>;

  constructor(readonly filePath: string) {}

  metadataAsync(): Promise<{ pageCount: number }> {
    return (this.meta ??= pdfiumCall('info', this.filePath));
  }

  textPerPageAsync(): Promise<PdfiumPageText[]> {
    return (this.text ??= pdfiumCall('text', this.filePath));
  }

  imagesPerPageAsync(): Promise<PdfiumPageImage[]> {
    return (this.images ??= pdfiumCall<Array<Omit<PdfiumPageImage, 'data'> & { data: Uint8Array }>>('images', this.filePath)
      .then((list) => list.map((img) => ({ ...img, data: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength) }))));
  }

  documentAsync(): Promise<{ imagePages: number[] }> {
    return (this.imagePages ??= pdfiumCall('imagePages', this.filePath));
  }
}
