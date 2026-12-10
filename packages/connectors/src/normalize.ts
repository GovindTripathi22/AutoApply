import crypto from 'crypto';
import * as cheerio from 'cheerio';
import type { ApplyMethod, RemoteWorkType } from '@autoapply/shared';
import type { RawJob } from './types';

export interface NormalizedJobPayload {
  jobHash: string;
  canonicalUrl: string;
  externalId: string;
  source: string;
  title: string;
  company: string;
  location: string;
  remoteFlag: boolean;
  remoteType: RemoteWorkType;
  description: string;
  requirements: string[];
  salary: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
  postedAt: string;
  applyUrl: string;
  applyMethod: ApplyMethod;
  applyEmail: string;
  discoveredAt: string;
  rawJson: string;
}

const STRIP_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'referer',
  'fbclid',
  'gclid',
  'trk',
  'trackingid',
  'source',
]);

export function canonicalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (STRIP_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    let out = parsed.toString();
    if (out.endsWith('/') && parsed.pathname !== '/') {
      out = out.slice(0, -1);
    }
    return out;
  } catch {
    return trimmed;
  }
}

export function normalizeMatchToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|pvt|private|limited|gmbh)\b\.?/g, ' ')
    .replace(/[^a-z0-9\s+#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeJobHash(canonicalUrl: string, title: string, company: string): string {
  const key = [
    canonicalUrl.toLowerCase(),
    normalizeMatchToken(title),
    normalizeMatchToken(company),
  ].join('|');
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export function sanitizeHttpUrl(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^[\s<("'`[]+/, '')
    .replace(/[\s>)"'`.,;:\]]+$/, '');
  if (!cleaned || !/^https?:\/\//i.test(cleaned)) return null;
  if (/[\s'<>]/.test(cleaned)) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) return null;
    // Reject obvious TLD-glued typos like "planting.spacewe're" or trailing non-TLD words
    const tld = host.split('.').pop() ?? '';
    if (tld.length < 2 || tld.length > 24 || !/^[a-z]+$/.test(tld)) return null;
    return canonicalizeUrl(parsed.toString());
  } catch {
    return null;
  }
}

export function extractHttpUrlsFromHtml(input: string): string[] {
  if (!input) return [];
  const found: string[] = [];
  const pushValid = (candidate: string | undefined) => {
    if (!candidate) return;
    const valid = sanitizeHttpUrl(candidate);
    if (valid && !found.includes(valid)) {
      found.push(valid);
    }
  };

  if (/<[a-z][\s\S]*>/i.test(input)) {
    const $ = cheerio.load(input);
    $('a[href]').each((_, el) => {
      pushValid($(el).attr('href'));
    });
  }

  const plainText = cleanHtmlToText(input);
  const matches = plainText.match(/https?:\/\/[^\s<>)"'`]+/gi) ?? [];
  for (const m of matches) {
    pushValid(m);
  }
  return found;
}

const LOCATION_ALIAS_GROUPS: string[][] = [
  ['bengaluru', 'bangalore', 'blr'],
  ['san francisco', 'sf', 'bay area'],
  ['new york', 'nyc', 'manhattan', 'brooklyn'],
  ['united states', 'usa', 'us', 'u.s.', 'u.s.a.'],
  ['united kingdom', 'uk', 'u.k.', 'britain'],
  ['london', 'uk', 'united kingdom'],
  ['india', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'hyderabad', 'pune', 'chennai', 'noida', 'gurgaon', 'gurugram'],
  ['europe', 'eu', 'emea'],
];

export function matchesLocationQuery(
  jobLocation: string,
  remoteFlag: boolean,
  queryLocation?: string,
  remoteOnly?: boolean
): boolean {
  const locLower = (jobLocation || '').toLowerCase().trim();
  const isRemote =
    remoteFlag || /\b(remote|anywhere|worldwide|distributed|global|work from home|wfh)\b/i.test(locLower);

  if (remoteOnly && !isRemote) {
    return false;
  }

  const rawQuery = (queryLocation ?? '').trim().toLowerCase();
  if (!rawQuery || /^(any|anywhere|all|worldwide|global)$/i.test(rawQuery)) {
    return true;
  }

  if (/^remote$/i.test(rawQuery)) {
    return isRemote;
  }

  // A worldwide / anywhere / unspecified-remote job is open to candidates from any location
  if (
    /\b(worldwide|anywhere|global|all\s+countries|international)\b/i.test(locLower) ||
    locLower === 'remote' ||
    locLower === 'remote (worldwide)' ||
    locLower === 'remote - global'
  ) {
    return true;
  }

  const tokens = rawQuery
    .split(/[,;/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return true;

  const expanded = new Set<string>(tokens);
  for (const token of tokens) {
    for (const group of LOCATION_ALIAS_GROUPS) {
      if (group.includes(token)) {
        for (const alias of group) expanded.add(alias);
      }
    }
  }

  for (const candidate of expanded) {
    if (candidate.length <= 2) {
      const re = new RegExp(`\\b${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(locLower)) return true;
    } else if (locLower.includes(candidate)) {
      return true;
    }
  }

  return false;
}

export function cleanHtmlToText(input: string): string {
  if (!input) return '';
  const hasHtml = /<[a-z][\s\S]*>/i.test(input);
  if (!hasHtml) {
    return input
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const $ = cheerio.load(input);
  $('script, style, noscript').remove();
  $('br').replaceWith('\n');
  $('a').each((_, el) => {
    $(el).before(' ');
    $(el).after(' ');
  });
  $('li').each((_, el) => {
    const text = $(el).text().trim();
    if (text) $(el).replaceWith(`\n- ${text}\n`);
  });
  $('p, div, h1, h2, h3, h4, tr, section, article').each((_, el) => {
    $(el).before('\n');
    $(el).after('\n');
  });

  return $.text()
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractRequirementsFromText(text: string): string[] {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const reqs: string[] = [];
  let inReqSection = false;

  for (const line of lines) {
    if (
      /^(requirements|qualifications|what we['’]?re looking for|must have|you bring|skills|minimum qualifications)/i.test(
        line.replace(/[:#*]/g, '').trim()
      )
    ) {
      inReqSection = true;
      continue;
    }
    if (
      inReqSection &&
      /^(benefits|perks|about us|compensation|nice to have|why join)/i.test(
        line.replace(/[:#*]/g, '').trim()
      )
    ) {
      inReqSection = false;
    }

    if (line.startsWith('- ') || line.startsWith('• ') || line.startsWith('* ')) {
      const cleaned = line.replace(/^[-•*]\s+/, '').trim();
      if (cleaned.length >= 6 && cleaned.length <= 280) {
        if (
          inReqSection ||
          /\b(years?|experience|proficient|typescript|python|react|node|sql|aws|docker|kubernetes|degree|b\.?s\.?|m\.?s\.?)\b/i.test(
            cleaned
          )
        ) {
          reqs.push(cleaned);
        }
      }
    }
    if (reqs.length >= 16) break;
  }

  return Array.from(new Set(reqs));
}

export function parseSalaryRange(
  salaryText: string,
  fallbackText = ''
): {
  salary: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
} {
  const combined = `${salaryText} ${fallbackText}`.trim();
  if (!combined) {
    return { salary: '', salaryMin: null, salaryMax: null, salaryCurrency: 'USD' };
  }

  const currency = /₹|INR|\bLPA\b/i.test(combined)
    ? 'INR'
    : /€|\bEUR\b/i.test(combined)
      ? 'EUR'
      : /£|\bGBP\b/i.test(combined)
        ? 'GBP'
        : 'USD';

  // Match patterns like "$120,000 - $160,000", "$120k-$150k", "₹18L - ₹28L"
  const rangeMatch =
    salaryText.match(
      /([$€£₹]?\s*\d+(?:[.,]\d+)?\s*[kKlL]?)\s*(?:-|to|–|—)\s*([$€£₹]?\s*\d+(?:[.,]\d+)?\s*[kKlL]?)/
    ) ||
    fallbackText.match(
      /([$€£₹]\s*\d+(?:[.,]\d+)?\s*[kKlL]?)\s*(?:-|to|–|—)\s*([$€£₹]?\s*\d+(?:[.,]\d+)?\s*[kKlL]?)/
    );

  const toNumber = (token: string): number | null => {
    const clean = token.replace(/[$€£₹,\s]/g, '').toLowerCase();
    const num = parseFloat(clean.replace(/[kl]$/, ''));
    if (!Number.isFinite(num)) return null;
    if (clean.endsWith('k')) return Math.round(num * 1000);
    if (clean.endsWith('l')) return Math.round(num * 100_000);
    return Math.round(num);
  };

  if (rangeMatch) {
    const min = toNumber(rangeMatch[1]);
    const max = toNumber(rangeMatch[2]);
    return {
      salary: salaryText.trim() || `${rangeMatch[1].trim()} - ${rangeMatch[2].trim()}`,
      salaryMin: min,
      salaryMax: max,
      salaryCurrency: currency,
    };
  }

  const singleMatch = (salaryText || fallbackText).match(
    /([$€£₹]\s*\d+(?:[.,]\d+)?\s*[kKlL]?)/
  );
  if (singleMatch) {
    const val = toNumber(singleMatch[1]);
    return {
      salary: salaryText.trim() || singleMatch[1].trim(),
      salaryMin: val,
      salaryMax: val,
      salaryCurrency: currency,
    };
  }

  return {
    salary: salaryText.trim(),
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: currency,
  };
}

export function inferRemoteStatus(
  location: string,
  title: string,
  description: string,
  explicitFlag?: boolean,
  explicitType?: RemoteWorkType
): { remoteFlag: boolean; remoteType: RemoteWorkType } {
  if (explicitType && explicitType !== 'unknown') {
    return {
      remoteFlag: explicitFlag ?? explicitType === 'remote',
      remoteType: explicitType,
    };
  }

  const haystack = `${location} ${title}`.toLowerCase();
  if (/\b(hybrid)\b/.test(haystack)) {
    return { remoteFlag: false, remoteType: 'hybrid' };
  }
  if (/\b(remote|work from home|wfh|distributed|anywhere)\b/.test(haystack) || explicitFlag) {
    return { remoteFlag: true, remoteType: 'remote' };
  }
  if (/\b(on-?site|in-?office|in person)\b/.test(haystack)) {
    return { remoteFlag: false, remoteType: 'onsite' };
  }

  const descLower = description.slice(0, 800).toLowerCase();
  if (/\b(100% remote|fully remote|remote-first)\b/.test(descLower)) {
    return { remoteFlag: true, remoteType: 'remote' };
  }
  if (/\b(hybrid)\b/.test(descLower)) {
    return { remoteFlag: false, remoteType: 'hybrid' };
  }

  return { remoteFlag: Boolean(explicitFlag), remoteType: explicitFlag ? 'remote' : 'unknown' };
}

export function detectApplyDetails(
  applyUrl: string,
  description: string,
  explicitMethod?: ApplyMethod,
  explicitEmail?: string
): { applyUrl: string; applyMethod: ApplyMethod; applyEmail: string } {
  const emailMatch =
    explicitEmail?.trim() ||
    applyUrl.match(/^mailto:([^\s?]+)/i)?.[1] ||
    description.match(/\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i)?.[1] ||
    '';

  if (explicitMethod && explicitMethod !== 'unknown') {
    return {
      applyUrl,
      applyMethod: explicitMethod,
      applyEmail: emailMatch,
    };
  }

  if (applyUrl.startsWith('mailto:') || (!applyUrl && emailMatch)) {
    return { applyUrl, applyMethod: 'email', applyEmail: emailMatch };
  }

  if (
    /(linkedin\.com\/jobs\/view|naukri\.com|wellfound\.com|instahyre\.com|internshala\.com)/i.test(
      applyUrl
    )
  ) {
    return { applyUrl, applyMethod: 'easy_apply', applyEmail: emailMatch };
  }

  if (applyUrl.startsWith('http')) {
    return { applyUrl, applyMethod: 'external_form', applyEmail: emailMatch };
  }

  return { applyUrl, applyMethod: emailMatch ? 'email' : 'unknown', applyEmail: emailMatch };
}

export function normalizeRawJob(raw: RawJob, discoveredAt = new Date().toISOString()): NormalizedJobPayload {
  const canonical = canonicalizeUrl(raw.url || raw.applyUrl || '');
  const cleanDescription = cleanHtmlToText(raw.description);
  const title = raw.title.trim();
  const company = raw.company.trim() || 'Unknown Company';
  const location = (raw.location ?? '').trim() || (raw.remoteFlag ? 'Remote' : 'Unspecified');
  const remote = inferRemoteStatus(
    location,
    title,
    cleanDescription,
    raw.remoteFlag,
    raw.remoteType
  );
  const requirements =
    raw.requirements && raw.requirements.length > 0
      ? raw.requirements
      : extractRequirementsFromText(cleanDescription);
  const salaryParsed = parseSalaryRange(raw.salary ?? '', cleanDescription.slice(0, 1200));
  const applyDetails = detectApplyDetails(
    canonicalizeUrl(raw.applyUrl || raw.url || ''),
    cleanDescription,
    raw.applyMethod,
    raw.applyEmail
  );

  const jobHash = computeJobHash(canonical || `${raw.source}:${raw.externalId ?? title}`, title, company);

  return {
    jobHash,
    canonicalUrl: canonical || raw.url,
    externalId: raw.externalId ?? jobHash,
    source: raw.source,
    title,
    company,
    location,
    remoteFlag: remote.remoteFlag,
    remoteType: remote.remoteType,
    description: cleanDescription,
    requirements,
    salary: salaryParsed.salary,
    salaryMin: raw.salaryMin ?? salaryParsed.salaryMin,
    salaryMax: raw.salaryMax ?? salaryParsed.salaryMax,
    salaryCurrency: raw.salaryCurrency ?? salaryParsed.salaryCurrency,
    postedAt: raw.postedAt || discoveredAt,
    applyUrl: applyDetails.applyUrl || canonical,
    applyMethod: applyDetails.applyMethod,
    applyEmail: applyDetails.applyEmail,
    discoveredAt,
    rawJson: JSON.stringify(raw.raw ?? {}),
  };
}

function bigrams(str: string): Set<string> {
  const s = normalizeMatchToken(str).replace(/\s+/g, '');
  const out = new Set<string>();
  if (s.length < 2) {
    if (s) out.add(s);
    return out;
  }
  for (let i = 0; i < s.length - 1; i++) {
    out.add(s.slice(i, i + 2));
  }
  return out;
}

export function diceSimilarity(a: string, b: string): number {
  const setA = bigrams(a);
  const setB = bigrams(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const bg of setA) {
    if (setB.has(bg)) intersection++;
  }
  return (2 * intersection) / (setA.size + setB.size);
}

/**
 * Cross-source fuzzy deduplication using company + title + location similarity.
 */
export function isFuzzyDuplicateJob(
  candidate: { title: string; company: string; location: string; canonicalUrl: string },
  existing: { title: string; company: string; location: string; canonicalUrl: string }
): boolean {
  if (
    candidate.canonicalUrl &&
    existing.canonicalUrl &&
    candidate.canonicalUrl.toLowerCase() === existing.canonicalUrl.toLowerCase()
  ) {
    return true;
  }

  const companySim = diceSimilarity(candidate.company, existing.company);
  if (companySim < 0.84) return false;

  const titleSim = diceSimilarity(candidate.title, existing.title);
  if (titleSim < 0.85) return false;

  const locA = normalizeMatchToken(candidate.location);
  const locB = normalizeMatchToken(existing.location);
  if (!locA || !locB || locA === 'unspecified' || locB === 'unspecified') {
    return true;
  }
  if (locA.includes('remote') && locB.includes('remote')) {
    return true;
  }
  const locSim = diceSimilarity(locA, locB);
  return locSim >= 0.7 || locA.includes(locB) || locB.includes(locA);
}
