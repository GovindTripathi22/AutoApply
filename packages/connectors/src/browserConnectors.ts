import fs from 'fs';
import path from 'path';
import type { Connector, ConnectorQuery, RawJob } from './types';

export interface BrowserConnectorSpec {
  id: string;
  name: string;
  buildSearchUrl: (keywords: string, location?: string) => string;
  cardSelector: string;
  loginWallPattern: RegExp;
  defaultApplyMethod: 'easy_apply' | 'external_form';
}

export interface BrowserScrapeResult {
  loggedOut: boolean;
  items: Array<{
    title: string;
    company: string;
    location: string;
    url: string;
    snippet: string;
    postedAt?: string;
    salary?: string;
  }>;
}

export type BrowserScrapeFn = (params: {
  profileDir: string;
  searchUrl: string;
  cardSelector: string;
  loginWallPattern: RegExp;
}) => Promise<BrowserScrapeResult>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveBrowserExecutablePath(defaultPath: string | undefined): string | undefined {
  if (defaultPath && fs.existsSync(defaultPath)) {
    return defaultPath;
  }
  const candidates = [
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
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

export async function runPlaywrightSearchWithHumanScroll(params: {
  profileDir: string;
  searchUrl: string;
  cardSelector: string;
  loginWallPattern: RegExp;
}): Promise<BrowserScrapeResult> {
  const { chromium } = await import('playwright');
  const resolvedProfile = path.resolve(params.profileDir || './data/playwright-profile');
  fs.mkdirSync(resolvedProfile, { recursive: true });
  const executablePath = resolveBrowserExecutablePath(chromium.executablePath());

  const context = await chromium.launchPersistentContext(resolvedProfile, {
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    viewport: { width: 1366, height: 840 },
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(params.searchUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await sleep(900 + Math.floor(Math.random() * 800));

    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 2000) ?? '');
    if (params.loginWallPattern.test(bodyText) && !(await page.$(params.cardSelector))) {
      return { loggedOut: true, items: [] };
    }

    // Slow human-like scrolling across search results
    for (let step = 0; step < 3; step++) {
      await page.mouse.wheel(0, 420 + Math.floor(Math.random() * 260));
      await sleep(650 + Math.floor(Math.random() * 650));
    }

    const items = await page.evaluate((selector) => {
      const nodes = Array.from(document.querySelectorAll(selector)).slice(0, 25);
      const titleSelectors = [
        '.base-search-card__title',
        '.job-card-list__title',
        'h3',
        '.title',
        'a.title',
      ];
      const companySelectors = [
        '.base-search-card__subtitle',
        '.job-card-container__primary-description',
        '.artdeco-entity-lockup__subtitle',
        '.company_name',
        '.comp-name',
        'h4',
      ];
      const locSelectors = [
        '.job-search-card__location',
        '.job-card-container__metadata-item',
        '.locWdth',
        '.location',
      ];

      return nodes
        .map((node) => {
          const linkEl =
            node.querySelector('a.base-card__full-link[href], a.job-card-container__link[href], a[href]') ||
            (node.tagName === 'A' ? node : null);
          const href = (linkEl as HTMLAnchorElement | null)?.href || '';

          const rawLines = (node.textContent || '')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
          const dedupedLines: string[] = [];
          for (const line of rawLines) {
            if (dedupedLines[dedupedLines.length - 1] !== line) {
              dedupedLines.push(line);
            }
          }

          let title = '';
          for (const sel of titleSelectors) {
            const text = node.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim();
            if (text) {
              title = text;
              break;
            }
          }
          if (!title) title = dedupedLines[0] || '';

          let company = '';
          for (const sel of companySelectors) {
            const text = node.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim();
            if (text) {
              company = text;
              break;
            }
          }
          if (!company) company = dedupedLines.find((l) => l !== title) || '';

          let location = '';
          for (const sel of locSelectors) {
            const text = node.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim();
            if (text) {
              location = text;
              break;
            }
          }
          if (!location) location = dedupedLines.find((l) => l !== title && l !== company) || '';

          return {
            title,
            company,
            location,
            url: href,
            snippet: dedupedLines.slice(0, 8).join(' · '),
          };
        })
        .filter((item) => item.title && item.url);
    }, params.cardSelector);

    return { loggedOut: false, items };
  } finally {
    await context.close();
  }
}

export class PlaywrightJobSearchConnector implements Connector {
  readonly id: string;
  readonly name: string;
  readonly kind = 'browser' as const;
  readonly tier = 'browser' as const;
  readonly requiresAuthOrKey = true;
  private readonly spec: BrowserConnectorSpec;
  private readonly scrapeFn: BrowserScrapeFn;

  constructor(spec: BrowserConnectorSpec, scrapeFn: BrowserScrapeFn = runPlaywrightSearchWithHumanScroll) {
    this.id = spec.id;
    this.name = spec.name;
    this.spec = spec;
    this.scrapeFn = scrapeFn;
  }

  async fetchNew(_since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const profileDir = query.playwrightProfileDir || './data/playwright-profile';
    const searchUrl = this.spec.buildSearchUrl(query.keywords || 'software engineer', query.location);
    try {
      const res = await this.scrapeFn({
        profileDir,
        searchUrl,
        cardSelector: this.spec.cardSelector,
        loginWallPattern: this.spec.loginWallPattern,
      });

      if (res.loggedOut) {
        query.onStatusNote?.(
          `${this.name}: sign in once inside the persistent Playwright profile (${profileDir}) to unlock search results.`
        );
        return [];
      }

      return res.items.map((item) => ({
        externalId: `${this.id}:${item.url}`,
        title: item.title,
        company: item.company || this.name,
        location: item.location || query.location || 'Unspecified',
        remoteFlag: /\bremote\b/i.test(`${item.location} ${item.title} ${item.snippet}`),
        description: item.snippet || item.title,
        salary: item.salary,
        postedAt: item.postedAt,
        source: this.id,
        url: item.url,
        applyUrl: item.url,
        applyMethod: this.spec.defaultApplyMethod,
      }));
    } catch (err) {
      query.onStatusNote?.(
        `${this.name}: browser search skipped (${err instanceof Error ? err.message : String(err)})`
      );
      return [];
    }
  }
}

export const BROWSER_CONNECTOR_SPECS: BrowserConnectorSpec[] = [
  {
    id: 'linkedin',
    name: 'LinkedIn Jobs (Past 24h)',
    buildSearchUrl: (keywords, location) =>
      `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(keywords)}&location=${encodeURIComponent(location || '')}&f_TPR=r86400`,
    cardSelector: '.jobs-search__results-list li, .job-card-container',
    loginWallPattern: /(join linkedin|sign in to view|authwall)/i,
    defaultApplyMethod: 'easy_apply',
  },
  {
    id: 'naukri',
    name: 'Naukri Search (Playwright)',
    buildSearchUrl: (keywords, location) => {
      const k = keywords.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const l = location ? `-in-${location.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : '';
      return `https://www.naukri.com/${k}-jobs${l}`;
    },
    cardSelector: '.srp-jobtuple-wrapper, article.jobTuple',
    loginWallPattern: /(login to apply|verify you are human)/i,
    defaultApplyMethod: 'easy_apply',
  },
  {
    id: 'foundit',
    name: 'Foundit (Monster India)',
    buildSearchUrl: (keywords, location) =>
      `https://www.foundit.in/srp/results?query=${encodeURIComponent(keywords)}&locations=${encodeURIComponent(location || '')}`,
    cardSelector: '.cardContainer, [data-job-id]',
    loginWallPattern: /(sign in to continue|captcha)/i,
    defaultApplyMethod: 'easy_apply',
  },
  {
    id: 'instahyre',
    name: 'Instahyre Search',
    buildSearchUrl: (keywords) =>
      `https://www.instahyre.com/candidate/opportunities/?search=${encodeURIComponent(keywords)}`,
    cardSelector: '.employer-block, .opportunity-card',
    loginWallPattern: /(login|sign in to your account)/i,
    defaultApplyMethod: 'easy_apply',
  },
  {
    id: 'wellfound',
    name: 'Wellfound (AngelList)',
    buildSearchUrl: (keywords) =>
      `https://wellfound.com/jobs?q=${encodeURIComponent(keywords)}`,
    cardSelector: '[data-test="StartupResult"], [data-test="JobListing"]',
    loginWallPattern: /(log in|create your account|cloudflare)/i,
    defaultApplyMethod: 'easy_apply',
  },
  {
    id: 'internshala',
    name: 'Internshala Search',
    buildSearchUrl: (keywords) =>
      `https://internshala.com/jobs/${keywords.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-jobs/`,
    cardSelector: '.individual_internship, .job_listing',
    loginWallPattern: /(login to view|register as student)/i,
    defaultApplyMethod: 'easy_apply',
  },
];

export function createBrowserConnectors(scrapeFn?: BrowserScrapeFn): Connector[] {
  return BROWSER_CONNECTOR_SPECS.map((spec) => new PlaywrightJobSearchConnector(spec, scrapeFn));
}
