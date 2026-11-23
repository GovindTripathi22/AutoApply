import fs from 'fs';
import path from 'path';
import { PDFParse } from 'pdf-parse';
import type { StructuredLogger } from '../logger';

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

export function resolveChromiumExecutablePath(
  defaultPath: string | undefined
): string | undefined {
  if (defaultPath && fs.existsSync(defaultPath)) {
    return defaultPath;
  }
  const candidates = [
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  if (fs.existsSync('/ms-playwright')) {
    try {
      const entries = fs.readdirSync('/ms-playwright');
      for (const entry of entries) {
        const shellPath = path.join(
          '/ms-playwright',
          entry,
          'chrome-headless-shell-linux64',
          'chrome-headless-shell'
        );
        if (fs.existsSync(shellPath)) return shellPath;
        const fullPath = path.join('/ms-playwright', entry, 'chrome-linux64', 'chrome');
        if (fs.existsSync(fullPath)) return fullPath;
      }
    } catch {
      // Ignore directory scan errors
    }
  }
  return undefined;
}

/**
 * Renders an HTML document to PDF using Playwright headless Chromium and
 * verifies reading-order text extraction + page count using `pdf-parse`.
 */
export async function renderHtmlToPdfWithPlaywright(params: {
  html: string;
  outputPath: string;
  format?: 'Letter' | 'A4';
}): Promise<Buffer> {
  const { chromium } = await import('playwright');
  const executablePath = resolveChromiumExecutablePath(chromium.executablePath());
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/executable doesn't exist|browserType\.launch|ENOENT|cannot find|failed to launch/i.test(msg)) {
      throw new Error(
        'PDF rendering requires headless Chromium. Run "npx playwright install chromium" on the host and try again.'
      );
    }
    throw new Error('Unable to launch headless browser for PDF generation. Check server logs for details.');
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
