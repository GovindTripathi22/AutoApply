import fs from 'fs';
import path from 'path';
import { PDFParse } from 'pdf-parse';
import {
  ChromiumNotFoundError,
  launchBrowser,
  resolveChromiumExecutablePath,
} from '@autoapply/connectors';
import type { StructuredLogger } from '../logger';

export { resolveChromiumExecutablePath };

export interface RenderedPdfVerification {
  pdfPath: string;
  pdfBuffer: Buffer;
  extractedText: string;
  pageCount: number;
}

export type HtmlToPdfRenderFn = (params: {
  html: string;
  outputPath: string;
  format?: 'Letter' | 'A4';
}) => Promise<Buffer>;

/**
 * Renders an HTML document to PDF using Playwright headless Chromium and
 * verifies reading-order text extraction + page count using `pdf-parse`.
 */
export async function renderHtmlToPdfWithPlaywright(params: {
  html: string;
  outputPath: string;
  format?: 'Letter' | 'A4';
}): Promise<Buffer> {
  let browser;
  try {
    browser = await launchBrowser({ headless: true });
  } catch (err) {
    if (err instanceof ChromiumNotFoundError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to launch headless browser for PDF generation: ${msg}`);
  }
  try {
    const page = await browser.newPage();
    await page.setContent(params.html, { waitUntil: 'load' });
    const pdfBuffer = Buffer.from(
      await page.pdf({
        format: params.format ?? 'Letter',
        printBackground: false,
      })
    );
    fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });
    fs.writeFileSync(params.outputPath, pdfBuffer);
    return pdfBuffer;
  } finally {
    await browser.close();
  }
}

export async function extractPdfTextWithPdfParse(pdfBuffer: Buffer): Promise<{
  text: string;
  pageCount: number;
}> {
  const parser = new PDFParse({ data: pdfBuffer });
  try {
    const result = await parser.getText();
    return {
      text: (result.text ?? '').trim(),
      pageCount: Math.max(1, result.total || result.pages?.length || 1),
    };
  } finally {
    await parser.destroy();
  }
}

export async function renderAndVerifyPdf(params: {
  html: string;
  outputPath: string;
  renderPdfFn?: HtmlToPdfRenderFn;
  logger?: StructuredLogger;
}): Promise<RenderedPdfVerification> {
  const renderFn = params.renderPdfFn ?? renderHtmlToPdfWithPlaywright;
  fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });

  const pdfBuffer = await renderFn({
    html: params.html,
    outputPath: params.outputPath,
    format: 'Letter',
  });

  if (!fs.existsSync(params.outputPath)) {
    fs.writeFileSync(params.outputPath, pdfBuffer);
  }

  let extractedText = '';
  let pageCount = 1;
  try {
    const parsed = await extractPdfTextWithPdfParse(pdfBuffer);
    extractedText = parsed.text;
    pageCount = parsed.pageCount;
  } catch (err) {
    params.logger?.warn('documents:pdf', 'pdf-parse failed on generated buffer', {
      outputPath: params.outputPath,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    pdfPath: params.outputPath,
    pdfBuffer,
    extractedText,
    pageCount,
  };
}
