/**
 * Text extraction from a downloaded PDF, via pdfjs-dist 3.11 (its CommonJS "legacy" build).
 *
 * Replaces pdf-parse for the Reports PDFs. pdf-parse bundles pdf.js 1.10 (2018) and rejected ~8 in
 * 10 Patient Clinical Report PDFs with "Invalid PDF structure" (measured 2026-10-21), although every
 * one was valid: PyMuPDF and pdfjs-dist 3.11 read all of them and every xref entry checked out.
 *
 * The optional `canvas` dependency is not needed for text; pdfjs only warns that rendering polyfills
 * are missing, so those warnings are silenced here.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pdfjs: any = null;

/** Loaded on first use, with pdfjs's "Cannot polyfill DOMMatrix/Path2D" canvas warnings muted. */
function loadPdfjs(): any { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (pdfjs) return pdfjs;
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (!/Cannot polyfill/.test(String(args[0]))) warn(...args);
  };
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    pdfjs = require('pdfjs-dist/legacy/build/pdf.js');
  } finally {
    console.warn = warn;
  }
  return pdfjs;
}

export interface PdfText {
  /** Every page's text, pages separated by a blank line, items on a page joined by newlines. */
  text: string;
  numPages: number;
}

export async function readPdfText(data: Buffer): Promise<PdfText> {
  const doc = await loadPdfjs().getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((item: { str?: string }) => item.str ?? '').join('\n'));
  }
  await doc.destroy();
  return { text: pages.join('\n\n'), numPages: doc.numPages };
}
