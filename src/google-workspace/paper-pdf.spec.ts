import { PDFDocument } from 'pdf-lib';

import { UnsupportedPagesError, buildPaperPdf, winAnsi } from './paper-pdf.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

async function twoPagePdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  d.addPage([300, 300]); d.addPage([300, 300]);
  return Buffer.from(await d.save());
}

describe('paper PDF (Drive working copy)', () => {
  it('a cover page, then every answer page in page order: PDF pages copied, photos one page each', async () => {
    const pdf = await buildPaperPdf({
      publicCode: 'ABCD-EFGH', versionNumber: 2, typedAnswer: null,
      pages: [
        { pageNumber: 3, mimeType: 'image/png', data: PNG },
        { pageNumber: 1, mimeType: 'application/pdf', data: await twoPagePdf() },
        { pageNumber: 2, mimeType: 'image/jpeg', data: JPG },
      ],
    });
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(1 + 2 + 1 + 1);
    expect(doc.getTitle()).toBe('Paper ABCD-EFGH v2');
    // The copied PDF pages keep their size; photos sit on A4.
    expect(doc.getPage(1).getSize()).toEqual({ width: 300, height: 300 });
    expect(Math.round(doc.getPage(3).getSize().width)).toBe(595);
  });

  it('a typed answer is written out (long text wraps onto more pages); characters the font lacks become "?"', async () => {
    const long = Array.from({ length: 400 }, (_, i) => `Line ${i} of the typed answer, with enough words to wrap.`).join('\n');
    const doc = await PDFDocument.load(await buildPaperPdf({ publicCode: 'X', versionNumber: 1, typedAnswer: `Answer: x² ≥ 0 ✓\n${long}`, pages: [] }));
    expect(doc.getPageCount()).toBeGreaterThan(5);
    expect(winAnsi('x² ≥ 0 ✓ café\tend')).toBe('x² ? 0 ? café    end');
  });

  it('a paper with pages pdf-lib cannot embed is refused as a whole (never copied incompletely)', async () => {
    await expect(buildPaperPdf({
      publicCode: 'X', versionNumber: 1, typedAnswer: null,
      pages: [{ pageNumber: 1, mimeType: 'image/jpeg', data: JPG }, { pageNumber: 2, mimeType: 'image/heic', data: Buffer.from('x') }, { pageNumber: 3, mimeType: 'image/webp', data: Buffer.from('y') }],
    })).rejects.toThrow(UnsupportedPagesError);
    const e = await buildPaperPdf({ publicCode: 'X', versionNumber: 1, typedAnswer: null, pages: [{ pageNumber: 1, mimeType: 'image/heic', data: Buffer.from('x') }] }).catch((x) => x);
    expect(e.formats).toEqual(['image/heic']);
  });

  it('never names the student: only the paper code and version', async () => {
    const pdf = await buildPaperPdf({ publicCode: 'Q7RT-9XYZ', versionNumber: 1, typedAnswer: 'hello', pages: [] });
    const doc = await PDFDocument.load(pdf);
    expect([doc.getTitle(), doc.getAuthor(), doc.getSubject()]).toEqual(['Paper Q7RT-9XYZ v1', undefined, undefined]);
  });
});
