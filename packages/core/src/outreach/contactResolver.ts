import * as cheerio from 'cheerio';
import type { NormalizedJobRecord } from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import { assertSafeOutboundUrl } from '../security/urlGuard';

export interface ParsedWaasFounder {
  name: string;
  title: string;
  linkedinUrl: string;
  email: string;
}

export interface ParsedEmailCandidate {
  email: string;
  sourceUrl: string;
  confidence: number;
}

export interface ResolvedOutreachContact {
  company: string;
  companyUrl: string;
  waasCompanyUrl: string;
  founderName: string;
  founderTitle: string;
  linkedinUrl: string;
  email: string;
  emailSourceUrl: string;
  emailConfidence: number;
  warnings: string[];
}

export interface ContactResolverOptions {
  fetchFn?: typeof fetch;
  logger?: StructuredLogger;
  timeoutMs?: number;
  /** Only for hermetic unit/integration tests serving local HTTP fixtures. */
  allowLocalhostForTests?: boolean;
}

const ENGINEERING_ROLE_RE =
  /\b(engineer|engineering|developer|swe|backend|frontend|full[\s-]?stack|devops|sre|platform|infra|infrastructure|systems|ml|machine learning|ai|data|security|mobile|ios|android|architect|software)\b/i;

const CTO_TITLE_RE = /\b(cto|chief technology officer|co-?founder\s*&\s*cto|vp\s+engineering|head\s+of\s+engineering|technical\s+co-?founder)\b/i;
const CEO_TITLE_RE = /\b(ceo|chief executive officer|co-?founder\s*&\s*ceo|founder\s*&\s*ceo)\b/i;

const EMAIL_RE = /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,24})\b/g;

const IGNORED_EMAIL_LOCAL_PARTS = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'notifications',
  'notification',
  'unsubscribe',
  'bounce',
  'mailer-daemon',
  'postmaster',
  'privacy',
  'legal',
  'dmca',
  'abuse',
  'security',
  'press',
  'media',
  'billing',
  'support',
]);

const IGNORED_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'sentry.io',
  'wixpress.com',
  'ycombinator.com',
  'workatastartup.com',
  'linkedin.com',
  'github.com',
  'twitter.com',
  'x.com',
  'w3.org',
]);

const ASSET_EXTENSION_RE = /\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?)$/i;

export function isEngineeringRole(roleTitle: string): boolean {
  return ENGINEERING_ROLE_RE.test(roleTitle || '');
}

export function selectTargetFounder(
  founders: ParsedWaasFounder[],
  roleTitle: string
): ParsedWaasFounder | null {
  if (founders.length === 0) return null;
  const wantTechnical = isEngineeringRole(roleTitle);

  if (wantTechnical) {
    const cto = founders.find((f) => CTO_TITLE_RE.test(f.title));
    if (cto) return cto;
    const ceoFallback = founders.find((f) => CEO_TITLE_RE.test(f.title));
    if (ceoFallback) return ceoFallback;
    return founders[0] ?? null;
  }

  const ceo = founders.find((f) => CEO_TITLE_RE.test(f.title));
  if (ceo) return ceo;
  const ctoFallback = founders.find((f) => CTO_TITLE_RE.test(f.title));
  if (ctoFallback) return ctoFallback;
  return founders[0] ?? null;
}

export function normalizeLinkedinProfileUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = u.hostname.toLowerCase();
    if (!host.endsWith('linkedin.com')) return '';
    if (!/\/in\/[a-zA-Z0-9._%-]+/i.test(u.pathname)) return '';
    const cleanPath = u.pathname.replace(/\/+$/, '');
    return `https://www.linkedin.com${cleanPath}`;
  } catch {
    return '';
  }
}

export function parseWaasCompanyHtml(
  html: string,
  pageUrl: string,
  roleTitle: string
): {
  companyUrl: string;
  founders: ParsedWaasFounder[];
  selectedFounder: ParsedWaasFounder | null;
} {
  const $ = cheerio.load(html);
  const founders: ParsedWaasFounder[] = [];
  const seenKeys = new Set<string>();

  // Extract company website link (excluding YC / social links)
  let companyUrl = '';
  const websiteLinkSelectors = [
    'a[data-testid="company-website"]',
    '.company-website a',
    'a[rel~="noopener"][href^="http"]',
    'a[href^="http"]',
  ];
  for (const sel of websiteLinkSelectors) {
    $(sel).each((_, el) => {
      if (companyUrl) return;
      const href = ($(el).attr('href') || '').trim();
      if (!href) return;
      try {
        const parsed = new URL(href, pageUrl);
        const host = parsed.hostname.toLowerCase();
        if (
          parsed.protocol !== 'http:' &&
          parsed.protocol !== 'https:'
        ) {
          return;
        }
        if (
          /(workatastartup\.com|ycombinator\.com|linkedin\.com|twitter\.com|x\.com|github\.com|crunchbase\.com|youtube\.com|facebook\.com|instagram\.com)/i.test(
            host
          )
        ) {
          return;
        }
        // Check link text or explicit selector match
        const text = $(el).text().trim().toLowerCase();
        if (
          sel.includes('company-website') ||
          text.includes('.') ||
          text.includes('website') ||
          text.includes('visit') ||
          parsed.pathname === '/' ||
          parsed.pathname === ''
        ) {
          companyUrl = parsed.origin;
        }
      } catch {
        // Ignore malformed hrefs
      }
    });
    if (companyUrl) break;
  }

  // Extract founder cards (WaaS markup & structured founder cards)
  const founderCardSelectors = [
    '[data-testid="founder-card"]',
    '.founder-card',
    '.founders .founder',
    '.yc-founder',
    'section:contains("Founder") li',
    'div:has(> a[href*="linkedin.com/in/"])',
  ];

  for (const sel of founderCardSelectors) {
    $(sel).each((_, el) => {
      const card = $(el);
      const liHref = card.find('a[href*="linkedin.com/in/"]').first().attr('href') || '';
      const linkedinUrl = normalizeLinkedinProfileUrl(liHref);
      const mailHref = card.find('a[href^="mailto:"]').first().attr('href') || '';
      const rawMail = mailHref.replace(/^mailto:/i, '').split('?')[0]?.trim() || '';

      const nameEl = card
        .find('[data-testid="founder-name"], .founder-name, h3, h4, strong, .font-bold, .name')
        .first();
      let name = nameEl.text().replace(/\s+/g, ' ').trim();
      const titleEl = card
        .find('[data-testid="founder-title"], .founder-title, .title, .role, p, small, span')
        .filter((_, node) => {
          const t = $(node).text().trim();
          return t.length > 0 && t !== name && /(founder|cto|ceo|chief|vp|head|engineer)/i.test(t);
        })
        .first();
      let title = titleEl.text().replace(/\s+/g, ' ').trim();

      if (!name) {
        // Prefer the first child element whose text does not look like a role title or link
        const candidateNameEl = card
          .find('span, p, div, a')
          .filter((_, node) => {
            const t = $(node).text().replace(/\s+/g, ' ').trim();
            const hrefAttr = $(node).attr('href') || '';
            return (
              t.length >= 3 &&
              t.length <= 50 &&
              !hrefAttr &&
              !/^(linkedin|twitter|x|email|github)$/i.test(t) &&
              !/(founder|cto|ceo|coo|cfo|chief|vp|head|engineer)/i.test(t) &&
              /^[A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){1,2}$/.test(t)
            );
          })
          .first();
        if (candidateNameEl.length > 0) {
          name = candidateNameEl.text().replace(/\s+/g, ' ').trim();
        }
      }

      if (!name) {
        const spacedText = (card.html() || card.text())
          .replace(/<[^>]+>/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&nbsp;/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const m = spacedText.match(/^([A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){1,2})\s*[-–,|]?\s*(.*)/);
        if (m) {
          name = m[1]
            .replace(/\s+(?:Co-?Founder|Founder|CTO|CEO|COO|CFO)$/i, '')
            .trim();
          if (!title && m[2]) {
            const roleMatch = m[2].match(/\b(Co-?Founder(?:\s*&\s*(?:CTO|CEO))?|CTO|CEO|Founder|VP Engineering|Head of Engineering)\b/i);
            if (roleMatch) title = roleMatch[0].trim();
          }
        }
      }

      if (!name || name.length < 2 || name.length > 80) return;
      if (!linkedinUrl && !title && !rawMail) return;

      const dedupeKey = `${name.toLowerCase()}|${linkedinUrl.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);

      founders.push({
        name,
        title: title || 'Founder',
        linkedinUrl,
        email: rawMail,
      });
    });
    if (founders.length > 0 && sel !== 'div:has(> a[href*="linkedin.com/in/"])') {
      break;
    }
  }

  // Fallback: scan any linkedin.com/in/ links if no structured card matched
  if (founders.length === 0) {
    $('a[href*="linkedin.com/in/"]').each((_, el) => {
      const href = $(el).attr('href') || '';
      const linkedinUrl = normalizeLinkedinProfileUrl(href);
      if (!linkedinUrl) return;
      const parentText = $(el).parent().text().replace(/\s+/g, ' ').trim();
      const linkText = $(el).text().replace(/\s+/g, ' ').trim();
      const candidateName =
        /^[A-Z][a-zA-Z.'-]+(?:\s+[A-Z][a-zA-Z.'-]+){1,2}$/.test(linkText)
          ? linkText
          : parentText.match(/\b([A-Z][a-zA-Z.'-]+\s+[A-Z][a-zA-Z.'-]+)\b/)?.[1] ?? '';
      const titleMatch = parentText.match(
        /\b(Co-?Founder(?:\s*&\s*(?:CTO|CEO))?|CTO|CEO|Founder|Technical Co-?Founder)\b/i
      );
      const dedupeKey = `${candidateName.toLowerCase()}|${linkedinUrl.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) return;
      seenKeys.add(dedupeKey);
      founders.push({
        name: candidateName || 'Founder',
        title: titleMatch?.[0] ?? 'Founder',
        linkedinUrl,
        email: '',
      });
    });
  }

  return {
    companyUrl,
    founders,
    selectedFounder: selectTargetFounder(founders, roleTitle),
  };
}

export interface RobotsRules {
  disallowedPaths: string[];
}

export function parseRobotsTxt(robotsContent: string, userAgent = 'AutoApply'): RobotsRules {
  const lines = (robotsContent || '').split(/\r?\n/);
  const targetUa = userAgent.toLowerCase();
  const specificDisallows: string[] = [];
  const wildcardDisallows: string[] = [];
  let activeGroup: 'none' | 'specific' | 'wildcard' = 'none';

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0]?.trim() ?? '';
    if (!line) {
      activeGroup = 'none';
      continue;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === 'user-agent') {
      const ua = value.toLowerCase();
      if (ua === targetUa || ua.includes('autoapply')) {
        activeGroup = 'specific';
      } else if (ua === '*' && activeGroup !== 'specific') {
        activeGroup = 'wildcard';
      } else if (activeGroup !== 'specific') {
        activeGroup = 'none';
      }
    } else if (directive === 'disallow' && value) {
      if (activeGroup === 'specific') specificDisallows.push(value);
      else if (activeGroup === 'wildcard') wildcardDisallows.push(value);
    }
  }

  return {
    disallowedPaths: specificDisallows.length > 0 ? specificDisallows : wildcardDisallows,
  };
}

export function isPathAllowedByRobots(pathname: string, rules: RobotsRules): boolean {
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;
  for (const disallow of rules.disallowedPaths) {
    if (disallow === '/') return false;
    if (disallow && normalized.startsWith(disallow)) return false;
  }
  return true;
}

function getRootDomain(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^www\./, '');
  const parts = clean.split('.');
  if (parts.length <= 2) return clean;
  return parts.slice(-2).join('.');
}

export function extractVisibleEmailsFromHtml(
  html: string,
  pageUrl: string,
  founderName = '',
  companyDomain = ''
): ParsedEmailCandidate[] {
  const $ = cheerio.load(html);
  const found = new Map<string, ParsedEmailCandidate>();
  const founderTokens = founderName
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const expectedRoot = companyDomain ? getRootDomain(companyDomain) : '';

  const considerEmail = (rawEmail: string, fromMailto: boolean) => {
    const email = rawEmail.trim().toLowerCase().replace(/[.,;:)>\]"']+$/, '');
    if (!email || !email.includes('@')) return;
    if (ASSET_EXTENSION_RE.test(email)) return;
    const [localPart, domain] = email.split('@');
    if (!localPart || !domain || !domain.includes('.')) return;
    if (IGNORED_EMAIL_LOCAL_PARTS.has(localPart)) return;
    if (IGNORED_EMAIL_DOMAINS.has(getRootDomain(domain))) return;

    let confidence = fromMailto ? 0.8 : 0.7;
    const emailRoot = getRootDomain(domain);
    const matchesCompanyDomain = Boolean(expectedRoot && emailRoot === expectedRoot);
    if (matchesCompanyDomain) confidence += 0.1;

    if (founderTokens.some((tok) => localPart.includes(tok))) {
      confidence = Math.min(0.98, confidence + 0.12);
    } else if (/^(founders?|hiring|jobs|careers|talent|recruiting|hello|team|contact)$/i.test(localPart)) {
      confidence = Math.min(0.9, confidence + 0.05);
    }

    const existing = found.get(email);
    if (!existing || confidence > existing.confidence) {
      found.set(email, {
        email,
        sourceUrl: pageUrl,
        confidence: Number(confidence.toFixed(2)),
      });
    }
  };

  // 1. Explicit mailto: links
  $('a[href^="mailto:"]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    const cleaned = href.replace(/^mailto:/i, '').split('?')[0] ?? '';
    for (const part of cleaned.split(/[,;]/)) {
      considerEmail(part, true);
    }
  });

  // 2. Visible text only (strip script, style, noscript, template)
  $('script, style, noscript, template').remove();
  const visibleText = $('body').text() || $.text();
  for (const match of visibleText.matchAll(EMAIL_RE)) {
    if (match[1]) {
      considerEmail(match[1], false);
    }
  }

  return Array.from(found.values()).sort((a, b) => b.confidence - a.confidence);
}

async function safeFetchText(
  rawUrl: string,
  options: ContactResolverOptions
): Promise<{ ok: boolean; url: string; text: string; status: number }> {
  const url = options.allowLocalhostForTests
    ? new URL(rawUrl)
    : assertSafeOutboundUrl(rawUrl);

  const fetchImpl = options.fetchFn ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 6000);
  try {
    const res = await fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'AutoApply/1.0 (+local-first job search assistant)',
        Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5',
      },
    });
    if (!res.ok) {
      return { ok: false, url: res.url || url.toString(), text: '', status: res.status };
    }
    // Re-check final redirect target against urlGuard
    const finalUrl = res.url || url.toString();
    if (!options.allowLocalhostForTests) {
      assertSafeOutboundUrl(finalUrl);
    }
    const text = (await res.text()).slice(0, 350_000);
    return { ok: true, url: finalUrl, text, status: res.status };
  } catch (err) {
    options.logger?.warn('contact-resolver', 'Contact resolver fetch failed', {
      url: url.toString(),
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, url: url.toString(), text: '', status: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

export async function resolveOutreachContact(params: {
  job: Pick<NormalizedJobRecord, 'company' | 'title' | 'applyUrl' | 'applyEmail' | 'description'> & {
    canonicalUrl?: string;
    url?: string;
  };
  waasCompanyUrl?: string;
  companyWebsiteUrl?: string;
  skipNetworkFetch?: boolean;
  options?: ContactResolverOptions;
}): Promise<ResolvedOutreachContact> {
  const options = params.options ?? {};
  const warnings: string[] = [];
  const job = params.job;
  const primaryJobUrl = (job.url || job.canonicalUrl || job.applyUrl || '').trim();

  let waasCompanyUrl = (params.waasCompanyUrl || '').trim();
  if (!waasCompanyUrl) {
    const candidate = primaryJobUrl;
    if (/workatastartup\.com\/companies\//i.test(candidate)) {
      waasCompanyUrl = candidate;
    }
  }

  let companyUrl = (params.companyWebsiteUrl || '').trim();
  let founderName = '';
  let founderTitle = '';
  let linkedinUrl = '';
  const emailCandidates: ParsedEmailCandidate[] = [];

  // Existing explicit email from the job record itself (never guessed)
  if (job.applyEmail && job.applyEmail.includes('@')) {
    emailCandidates.push({
      email: job.applyEmail.trim().toLowerCase(),
      sourceUrl: primaryJobUrl || 'job_listing',
      confidence: 0.9,
    });
  }

  // Extract visible emails / LinkedIn links from job description text (never guessed)
  const desc = job.description || '';
  for (const m of desc.matchAll(EMAIL_RE)) {
    if (m[1]) {
      const local = m[1].split('@')[0]?.toLowerCase() ?? '';
      const dom = m[1].split('@')[1]?.toLowerCase() ?? '';
      if (!IGNORED_EMAIL_LOCAL_PARTS.has(local) && !IGNORED_EMAIL_DOMAINS.has(getRootDomain(dom))) {
        emailCandidates.push({
          email: m[1].toLowerCase(),
          sourceUrl: primaryJobUrl || 'job_description',
          confidence: 0.78,
        });
      }
    }
  }

  const descLinkedin = desc.match(/https?:\/\/(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9._%-]+/i)?.[0];
  if (descLinkedin) {
    linkedinUrl = normalizeLinkedinProfileUrl(descLinkedin);
  }

  if (!params.skipNetworkFetch && waasCompanyUrl) {
    const waasRes = await safeFetchText(waasCompanyUrl, options);
    if (waasRes.ok && waasRes.text) {
      const parsed = parseWaasCompanyHtml(waasRes.text, waasRes.url, job.title);
      if (parsed.companyUrl && !companyUrl) {
        companyUrl = parsed.companyUrl;
      }
      if (parsed.selectedFounder) {
        founderName = parsed.selectedFounder.name;
        founderTitle = parsed.selectedFounder.title;
        if (parsed.selectedFounder.linkedinUrl) {
          linkedinUrl = parsed.selectedFounder.linkedinUrl;
        }
        if (parsed.selectedFounder.email) {
          emailCandidates.push({
            email: parsed.selectedFounder.email.toLowerCase(),
            sourceUrl: waasRes.url,
            confidence: 0.95,
          });
        }
      }
      const waasEmails = extractVisibleEmailsFromHtml(waasRes.text, waasRes.url, founderName, '');
      emailCandidates.push(...waasEmails);
    } else {
      warnings.push('Could not fetch Work at a Startup company page; using available job details.');
    }
  }

  // Crawl up to 6 public pages on company website respecting robots.txt
  if (!params.skipNetworkFetch && companyUrl) {
    let baseOrigin = '';
    let companyDomain = '';
    try {
      const parsed = options.allowLocalhostForTests
        ? new URL(companyUrl)
        : assertSafeOutboundUrl(companyUrl);
      baseOrigin = parsed.origin;
      companyDomain = parsed.hostname;
    } catch (err) {
      warnings.push(
        `Skipped company website crawl (${err instanceof Error ? err.message : 'invalid URL'}).`
      );
    }

    if (baseOrigin) {
      let robotsRules: RobotsRules = { disallowedPaths: [] };
      const robotsRes = await safeFetchText(`${baseOrigin}/robots.txt`, options);
      if (robotsRes.ok && robotsRes.text) {
        robotsRules = parseRobotsTxt(robotsRes.text, 'AutoApply');
      }

      const candidatePaths = ['/', '/about', '/team', '/contact', '/careers', '/founders'];
      let fetchedPages = 0;
      for (const pagePath of candidatePaths) {
        if (fetchedPages >= 6) break;
        if (!isPathAllowedByRobots(pagePath, robotsRules)) {
          continue;
        }
        fetchedPages += 1;
        const pageRes = await safeFetchText(`${baseOrigin}${pagePath}`, options);
        if (!pageRes.ok || !pageRes.text) continue;
        const pageEmails = extractVisibleEmailsFromHtml(
          pageRes.text,
          pageRes.url,
          founderName,
          companyDomain
        );
        emailCandidates.push(...pageEmails);
        // Also pick up founder LinkedIn if still missing
        if (!linkedinUrl) {
          const parsedSite = parseWaasCompanyHtml(pageRes.text, pageRes.url, job.title);
          if (parsedSite.selectedFounder?.linkedinUrl) {
            linkedinUrl = parsedSite.selectedFounder.linkedinUrl;
            if (!founderName) founderName = parsedSite.selectedFounder.name;
            if (!founderTitle) founderTitle = parsedSite.selectedFounder.title;
          }
        }
        if (emailCandidates.some((c) => c.confidence >= 0.92)) {
          break;
        }
      }
    }
  }

  // Deduplicate and pick highest-confidence visible email (NEVER fabricate an email)
  const bestByEmail = new Map<string, ParsedEmailCandidate>();
  for (const cand of emailCandidates) {
    const existing = bestByEmail.get(cand.email);
    if (!existing || cand.confidence > existing.confidence) {
      bestByEmail.set(cand.email, cand);
    }
  }
  const rankedEmails = Array.from(bestByEmail.values()).sort((a, b) => b.confidence - a.confidence);
  const topEmail = rankedEmails[0] ?? null;

  if (!topEmail) {
    warnings.push(
      'No public email address found on the company website or listing. Email step will be skipped rather than guessing.'
    );
  }
  if (!linkedinUrl) {
    warnings.push(
      'No founder LinkedIn profile URL found yet. LinkedIn step will be skipped unless added.'
    );
  }

  return {
    company: job.company,
    companyUrl,
    waasCompanyUrl,
    founderName: founderName || 'Founder',
    founderTitle: founderTitle || (isEngineeringRole(job.title) ? 'CTO / Founding Team' : 'CEO / Founding Team'),
    linkedinUrl,
    email: topEmail?.email ?? '',
    emailSourceUrl: topEmail?.sourceUrl ?? '',
    emailConfidence: topEmail?.confidence ?? 0,
    warnings,
  };
}
