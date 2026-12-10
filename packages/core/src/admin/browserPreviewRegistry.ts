import fs from 'fs';
import path from 'path';
import type { AdminBrowserFrameRecord } from '@autoapply/shared';
import { launchBrowser } from '@autoapply/connectors';
import { assertSafeOutboundUrl } from '../security/urlGuard';

const MAX_LIVE_FRAMES = 20;
const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 4 MB safety ceiling per PNG frame

interface LiveAgentContext {
  currentUrl: string | null;
  currentUserEmail: string | null;
  currentJobTitle: string | null;
  currentCompany: string | null;
  updatedAt: string;
}

class BrowserPreviewRegistry {
  private readonly frames: AdminBrowserFrameRecord[] = [];
  private context: LiveAgentContext = {
    currentUrl: null,
    currentUserEmail: null,
    currentJobTitle: null,
    currentCompany: null,
    updatedAt: new Date().toISOString(),
  };

  setAgentContext(patch: Partial<LiveAgentContext>): void {
    this.context = {
      ...this.context,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
  }

  getAgentContext(): LiveAgentContext {
    return { ...this.context };
  }

  recordFrame(frame: AdminBrowserFrameRecord): void {
    const existingIdx = this.frames.findIndex((f) => f.id === frame.id);
    if (existingIdx >= 0) {
      this.frames.splice(existingIdx, 1);
    }
    this.frames.unshift(frame);
    if (this.frames.length > MAX_LIVE_FRAMES) {
      this.frames.length = MAX_LIVE_FRAMES;
    }
    this.context = {
      ...this.context,
      currentUrl: frame.url || this.context.currentUrl,
      currentJobTitle: frame.jobTitle || this.context.currentJobTitle,
      currentCompany: frame.company || this.context.currentCompany,
      updatedAt: frame.timestamp || new Date().toISOString(),
    };
  }

  recordScreenshotFile(params: {
    imagePath: string;
    queueItemId: number | null;
    jobId?: number | null;
    jobTitle?: string;
    company?: string;
    step: number;
    label: string;
    url: string;
    timestamp: string;
    source?: AdminBrowserFrameRecord['source'];
  }): void {
    try {
      if (!fs.existsSync(params.imagePath)) return;
      const stat = fs.statSync(params.imagePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_FRAME_BYTES) return;
      const base64 = fs.readFileSync(params.imagePath).toString('base64');
      this.recordFrame({
        id: `live-${params.queueItemId ?? 'manual'}-${params.step}-${Date.parse(params.timestamp) || Date.now()}`,
        queueItemId: params.queueItemId,
        jobId: params.jobId ?? null,
        jobTitle: params.jobTitle || this.context.currentJobTitle || 'Active Browser Session',
        company: params.company || this.context.currentCompany || 'AutoApply Agent',
        step: params.step,
        label: params.label,
        url: params.url,
        timestamp: params.timestamp,
        imageDataUrl: `data:image/png;base64,${base64}`,
        source: params.source ?? 'live_agent',
      });
    } catch {
      // Never block apply automation if preview frame encoding fails
    }
  }

  listFrames(limit = 12): AdminBrowserFrameRecord[] {
    return this.frames.slice(0, Math.max(1, Math.min(limit, MAX_LIVE_FRAMES)));
  }

  clear(): void {
    this.frames.length = 0;
  }
}

export const browserPreviewRegistry = new BrowserPreviewRegistry();

/**
 * Reads a persisted PNG screenshot from disk only if its resolved path remains
 * strictly confined within `screenshotsDir` (prevents path traversal).
 */
export function readConfinedScreenshotDataUrl(
  imagePath: string,
  screenshotsDir: string
): string | null {
  if (!imagePath || !screenshotsDir) return null;
  const resolvedBase = path.resolve(screenshotsDir);
  const resolvedTarget = path.resolve(imagePath);
  const boundary = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
  if (!resolvedTarget.startsWith(boundary)) {
    return null;
  }
  if (!resolvedTarget.toLowerCase().endsWith('.png')) {
    return null;
  }
  try {
    if (!fs.existsSync(resolvedTarget)) return null;
    const stat = fs.statSync(resolvedTarget);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_FRAME_BYTES) return null;
    const base64 = fs.readFileSync(resolvedTarget).toString('base64');
    return `data:image/png;base64,${base64}`;
  } catch {
    return null;
  }
}

/**
 * Captures a real headless Chromium viewport screenshot for the Admin-only live browser preview.
 * External URLs are strictly validated via `assertSafeOutboundUrl` to prevent SSRF.
 */
export async function captureAdminLiveBrowserFrame(params: {
  targetUrl?: string;
  localFallbackUrl?: string;
  jobTitle?: string;
  company?: string;
}): Promise<{ ok: boolean; frame: AdminBrowserFrameRecord | null; message: string }> {
  const rawExternal = (params.targetUrl ?? '').trim();
  let resolvedUrl = '';
  let isExternal = false;

  if (rawExternal) {
    assertSafeOutboundUrl(rawExternal);
    resolvedUrl = rawExternal;
    isExternal = true;
  } else if (params.localFallbackUrl) {
    resolvedUrl = params.localFallbackUrl;
  } else {
    return {
      ok: false,
      frame: null,
      message: 'No active agent URL available to capture.',
    };
  }

  const browser = await launchBrowser({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 780 },
      ignoreHTTPSErrors: false,
    });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      if (isExternal) {
        await page.route('**/*', (route) => {
          const reqUrl = route.request().url();
          try {
            assertSafeOutboundUrl(reqUrl);
            return route.continue();
          } catch {
            return route.abort('blockedbyclient');
          }
        });
      }
      await page.goto(resolvedUrl, { waitUntil: 'domcontentloaded', timeout: 12_000 });
      await page.waitForTimeout(500);
      const buffer = await page.screenshot({ type: 'png', fullPage: false });
      const title = (await page.title().catch(() => '')) || (isExternal ? 'External Apply Target' : 'AutoApply Workspace');
      const finalUrl = page.url() || resolvedUrl;
      const timestamp = new Date().toISOString();

      const frame: AdminBrowserFrameRecord = {
        id: `capture-${Date.now()}`,
        queueItemId: null,
        jobId: null,
        jobTitle: params.jobTitle || title,
        company: params.company || (isExternal ? new URL(finalUrl).hostname : 'AutoApply Agent'),
        step: 1,
        label: isExternal ? 'Live ATS Page Capture' : 'Live Workspace Capture',
        url: finalUrl,
        timestamp,
        imageDataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
        source: 'manual_capture',
      };

      browserPreviewRegistry.recordFrame(frame);
      return {
        ok: true,
        frame,
        message: `Captured live viewport frame from ${finalUrl}.`,
      };
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
