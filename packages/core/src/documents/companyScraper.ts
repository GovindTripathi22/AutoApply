import * as cheerio from 'cheerio';
import { assertSafeOutboundUrl } from '../security/urlGuard';

const ATS_HOSTS = [
  'greenhouse.io',
  'lever.co',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'recruitee.com',
  'linkedin.com',
  'naukri.com',
  'indeed.com',
  'remoteok.com',
  'remotive.com',
  'weworkremotely.com',
];

function isAtsOrBoardHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ATS_HOSTS.some((h) => lower === h || lower.endsWith(`.${h}`));
}

/**
 * Scrapes the target company's "/about" or homepage (when an actual company domain
 * is available) to give the cover letter grounded mission/product context.
 */
export async function scrapeCompanyAboutContext(params: {
  company: string;
  applyUrl?: string;
  canonicalUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<string> {
  const fetchFn = params.fetchFn ?? fetch;
  const rawUrl = params.applyUrl || params.canonicalUrl || '';
  if (!rawUrl.startsWith('http')) return '';

  let origin = '';
  try {
    const parsed = assertSafeOutboundUrl(rawUrl);
    if (isAtsOrBoardHost(parsed.hostname)) {
      return '';
    }
    origin = parsed.origin;
  } catch {
    return '';
  }

  const candidates = [`${origin}/about`, `${origin}/about-us`, `${origin}/company`, origin];

  for (const target of candidates) {
    try {
      const res = await fetchFn(target, {
        headers: {
          'User-Agent': 'AutoApplyDesktop/0.4 (+local-first)',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) continue;
      const html = await res.text();
      if (!html || html.length < 120) continue;

      const $ = cheerio.load(html);
      const metaDesc =
        $('meta[name="description"]').attr('content')?.trim() ||
        $('meta[property="og:description"]').attr('content')?.trim() ||
        '';
      const paragraphs = $('main p, article p, section p, p')
        .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
        .get()
        .filter((p) => p.length >= 45 && p.length <= 400 && !/cookie|privacy policy/i.test(p))
        .slice(0, 3);

      const snippet = [metaDesc, ...paragraphs].filter(Boolean).join(' ').trim();
      if (snippet.length >= 40) {
        return snippet.slice(0, 500);
      }
    } catch {
      // Ignore unreachable company sites
    }
  }

  return '';
}
