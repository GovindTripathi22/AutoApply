import * as cheerio from 'cheerio';
import { conditionalFetch, conditionalFetchJson } from './http';
import { cleanHtmlToText, extractHttpUrlsFromHtml, matchesLocationQuery } from './normalize';
import type { Connector, ConnectorQuery, RawJob } from './types';

const QUERY_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'role',
  'job',
  'jobs',
  'or',
  'of',
  'in',
  'at',
]);

function matchesQueryTerms(text: string, keywords: string): boolean {
  const cleaned = keywords
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b(?:github|linkedin|gitlab)\.com\/\S+/gi, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return true;
  const terms = cleaned
    .split(/[\s,/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !QUERY_STOP_WORDS.has(t));
  if (terms.length === 0) return true;
  const hay = text.toLowerCase();
  return terms.some((t) => hay.includes(t));
}

export class RemoteOkConnector implements Connector {
  readonly id = 'remoteok';
  readonly name = 'RemoteOK Public JSON';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const res = await conditionalFetchJson<
      Array<{
        id?: string;
        position?: string;
        company?: string;
        location?: string;
        description?: string;
        url?: string;
        apply_url?: string;
        date?: string;
        salary_min?: number;
        salary_max?: number;
        tags?: string[];
      }>
    >('https://remoteok.com/api', {
      etag: query.etag,
      lastModified: query.lastModified,
      fetchFn: query.fetchFn,
    });

    query.onHttpCacheUpdate?.({
      targetKey: this.id,
      etag: res.etag,
      lastModified: res.lastModified,
      notModified: res.notModified,
    });

    if (res.notModified || !Array.isArray(res.data)) return [];

    const jobs: RawJob[] = [];
    for (const item of res.data) {
      if (!item.position || !item.company) continue;
      const postedAt = item.date;
      if (since && postedAt && Date.parse(postedAt) < since.getTime()) continue;
      const combined = `${item.position} ${item.company} ${(item.tags ?? []).join(' ')} ${item.description ?? ''}`;
      if (!matchesQueryTerms(combined, query.keywords)) continue;
      if (!matchesLocationQuery(item.location || 'Remote', true, query.location, query.remoteOnly)) {
        continue;
      }

      jobs.push({
        externalId: String(item.id ?? item.url ?? item.position),
        title: item.position,
        company: item.company,
        location: item.location || 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description: item.description ?? '',
        salaryMin: item.salary_min ?? null,
        salaryMax: item.salary_max ?? null,
        salary:
          item.salary_min && item.salary_max
            ? `$${item.salary_min.toLocaleString()} - $${item.salary_max.toLocaleString()}`
            : '',
        postedAt,
        source: this.id,
        url: item.url || `https://remoteok.com/remote-jobs/${item.id}`,
        applyUrl: item.apply_url || item.url,
        applyMethod: 'external_form',
        raw: item as unknown as Record<string, unknown>,
      });
    }
    return jobs.slice(0, 60);
  }
}

export class RemotiveConnector implements Connector {
  readonly id = 'remotive';
  readonly name = 'Remotive Jobs API';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const isTechQuery =
      !query.keywords.trim() ||
      /\b(software|engineer|developer|full[-\s]?stack|frontend|backend|react|node|python|typescript|javascript|ai|ml|data|intern|sde|devops)\b/i.test(
        query.keywords
      );
    const endpoint = isTechQuery
      ? 'https://remotive.com/api/remote-jobs?category=software-dev&limit=80'
      : `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(query.keywords.trim().split(/[\s,]+/)[0] ?? '')}&limit=60`;

    const res = await conditionalFetchJson<{
      jobs?: Array<{
        id: number;
        url: string;
        title: string;
        company_name: string;
        candidate_required_location?: string;
        salary?: string;
        publication_date?: string;
        description?: string;
        tags?: string[];
      }>;
    }>(endpoint, {
      etag: query.etag,
      lastModified: query.lastModified,
      fetchFn: query.fetchFn,
    });

    query.onHttpCacheUpdate?.({
      targetKey: this.id,
      etag: res.etag,
      lastModified: res.lastModified,
      notModified: res.notModified,
    });

    if (res.notModified || !res.data?.jobs) return [];

    return res.data.jobs
      .filter((j) => {
        if (since && j.publication_date && Date.parse(j.publication_date) < since.getTime()) {
          return false;
        }
        const hay = `${j.title} ${j.company_name} ${(j.tags ?? []).join(' ')} ${j.description ?? ''}`;
        if (!matchesQueryTerms(hay, query.keywords)) return false;
        return matchesLocationQuery(
          j.candidate_required_location || 'Remote',
          true,
          query.location,
          query.remoteOnly
        );
      })
      .slice(0, 60)
      .map((j) => ({
        externalId: String(j.id),
        title: j.title,
        company: j.company_name,
        location: j.candidate_required_location || 'Remote',
        remoteFlag: true,
        remoteType: 'remote',
        description: j.description ?? '',
        salary: j.salary ?? '',
        postedAt: j.publication_date,
        source: this.id,
        url: j.url,
        applyUrl: j.url,
        applyMethod: 'external_form',
        raw: j as unknown as Record<string, unknown>,
      }));
  }
}

export class WeWorkRemotelyConnector implements Connector {
  readonly id = 'weworkremotely';
  readonly name = 'WeWorkRemotely RSS';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const res = await conditionalFetch('https://weworkremotely.com/remote-jobs.rss', {
      etag: query.etag,
      lastModified: query.lastModified,
      fetchFn: query.fetchFn,
    });

    query.onHttpCacheUpdate?.({
      targetKey: this.id,
      etag: res.etag,
      lastModified: res.lastModified,
      notModified: res.notModified,
    });

    if (res.notModified || !res.bodyText.trim()) return [];
    const $ = cheerio.load(res.bodyText, { xmlMode: true });
    const jobs: RawJob[] = [];

    $('item').each((_, el) => {
      const fullTitle = $(el).find('title').text().trim();
      const link = $(el).find('link').text().trim();
      const pubDate = $(el).find('pubDate').text().trim();
      const desc = $(el).find('description').text().trim();
      const region = $(el).find('region').text().trim() || 'Remote';

      if (since && pubDate && Date.parse(pubDate) < since.getTime()) return;
      if (!matchesQueryTerms(`${fullTitle} ${desc}`, query.keywords)) return;
      if (!matchesLocationQuery(region, true, query.location, query.remoteOnly)) return;

      const colonIdx = fullTitle.indexOf(':');
      const company = colonIdx > 0 ? fullTitle.slice(0, colonIdx).trim() : 'WeWorkRemotely';
      const title = colonIdx > 0 ? fullTitle.slice(colonIdx + 1).trim() : fullTitle;

      jobs.push({
        externalId: link,
        title,
        company,
        location: region,
        remoteFlag: true,
        remoteType: 'remote',
        description: desc,
        postedAt: pubDate ? new Date(pubDate).toISOString() : undefined,
        source: this.id,
        url: link,
        applyUrl: link,
        applyMethod: 'external_form',
      });
    });

    return jobs.slice(0, 60);
  }
}

export class HnWhoIsHiringConnector implements Connector {
  readonly id = 'hn_who_is_hiring';
  readonly name = 'HN Who Is Hiring (Algolia)';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const searchRes = await conditionalFetchJson<{
      hits?: Array<{ objectID: string; title: string; created_at: string }>;
    }>(
      'https://hn.algolia.com/api/v1/search_by_date?query=%22Ask%20HN:%20Who%20is%20hiring%22&tags=story&hitsPerPage=1',
      { fetchFn: query.fetchFn }
    );

    const story = searchRes.data?.hits?.[0];
    if (!story?.objectID) return [];

    const itemRes = await conditionalFetchJson<{
      children?: Array<{
        id: number;
        text?: string;
        created_at?: string;
      }>;
    }>(`https://hn.algolia.com/api/v1/items/${story.objectID}`, {
      etag: query.etag,
      lastModified: query.lastModified,
      fetchFn: query.fetchFn,
    });

    query.onHttpCacheUpdate?.({
      targetKey: this.id,
      etag: itemRes.etag,
      lastModified: itemRes.lastModified,
      notModified: itemRes.notModified,
    });

    if (itemRes.notModified || !itemRes.data?.children) return [];

    const jobs: RawJob[] = [];
    for (const comment of itemRes.data.children.slice(0, 120)) {
      if (!comment.text) continue;
      if (since && comment.created_at && Date.parse(comment.created_at) < since.getTime()) {
        continue;
      }
      const clean = cleanHtmlToText(comment.text);
      if (!matchesQueryTerms(clean, query.keywords)) continue;

      const extractedUrls = extractHttpUrlsFromHtml(comment.text);
      const pickBestHnUrl = (urls: string[]): string | undefined => {
        if (urls.length === 0) return undefined;
        // Prefer Direct ATS job links first (highest auto-apply success rate)
        const atsLink = urls.find((u) =>
          /(boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com|\.recruitee\.com)/i.test(
            u
          )
        );
        if (atsLink) return atsLink;
        // Next prefer explicit careers / jobs / hiring / workatastartup links
        const careerLink = urls.find((u) =>
          /(\/(careers|jobs|hiring|apply|openings)|workatastartup\.com|ycombinator\.com\/companies)/i.test(u)
        );
        if (careerLink) return careerLink;
        return urls[0];
      };

      const firstLineRaw = clean.split('\n')[0] || '';
      const firstLine = firstLineRaw.length > 220 ? firstLineRaw.slice(0, 220) : firstLineRaw;
      const parts = firstLine
        .split('|')
        .map((p) => p.trim())
        .filter(Boolean);
      const company =
        (parts[0] || 'HN Startup')
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/\s*\(YC\s*[SWFX]\d{2}\)/i, '')
          .trim() || 'HN Startup';
      const isNonRoleHeaderPart = (val: string) =>
        /^https?:\/\//i.test(val) ||
        /\b(remote|onsite|on-?site|hybrid|in\s*person|full[-\s]?time|part[-\s]?time|contract|visa|relocation|yc\s*[swfx]\d{2}|y\s*combinator)\b/i.test(
          val
        ) ||
        /^[A-Za-z\s.-]+,\s*(?:[A-Z]{2}|US|USA|UK|EU|India|Germany|Canada)\b/i.test(val);
      const headerRole = parts.slice(1).find((p) => p.length <= 70 && !isNonRoleHeaderPart(p));
      const bodyRoleMatch = clean.match(
        /\b((?:Senior|Junior|Staff|Full[-\s]?Stack|Front[-\s]?End|Back[-\s]?End|Founding|Mobile|Platform|Solutions|Software|ML|AI|Data|Product|DevOps|Site Reliability)(?:\s*[+\/&]\s*(?:Mobile|Web|Backend|Frontend|AI))?\s+(?:Software\s+Engineer(?:ing)?(?:\s+Intern)?|Full[-\s]?Stack\s+(?:Engineer|Developer)|Frontend\s+(?:Engineer|Developer)|Front[-\s]?End\s+(?:Engineer|Developer)|Backend\s+(?:Engineer|Developer)|Mobile\s+(?:Engineer|Developer)|Developer|Engineer(?:\s+Intern)?))\b/i
      );
      const rawTitle = headerRole || bodyRoleMatch?.[1]?.trim() || 'Software Engineer';
      const title =
        rawTitle
          .replace(/https?:\/\/\S+/gi, '')
          .replace(/\s+/g, ' ')
          .trim() || 'Software Engineer';

      const cleanLocationCandidate = (seg: string): string => {
        const trimmed = seg
          .replace(/https?:\/\/\S+/g, '')
          .replace(/\b(?:Full[-\s]?Time|Part[-\s]?Time|Visa\s+Sponsored|YC\s*[SWFX]\d{2})\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim();
        // Cut off if a sentence concatenated onto the last header pipe segment
        const cut =
          trimmed
            .split(
              /(?<=[a-z0-9])\s+(?:We\s+are|Our\s+team|Looking\s+for|Hiring\s+for|About\s+us)\b|(?<=[a-z])(?=[A-Z][a-z]{2,}\s+(?:is|are|was|builds|helps))/
            )[0]
            ?.trim() ?? trimmed;
        return cut.slice(0, 60).trim();
      };

      const rawLocationPart = parts.slice(1).find(
        (p) =>
          p.length <= 90 &&
          /\b(remote|onsite|on-?site|hybrid|in\s*person)\b|,\s*(?:[A-Z]{2}|US|USA|UK|India|Canada|Germany)\b/i.test(
            p
          )
      );
      const location =
        (rawLocationPart ? cleanLocationCandidate(rawLocationPart) : '') ||
        (/\bremote\b/i.test(firstLine) ? 'Remote' : 'Unspecified');
      const isRemote = /\bremote\b/i.test(`${location} ${clean.slice(0, 300)}`);
      if (!matchesLocationQuery(location, isRemote, query.location, query.remoteOnly)) continue;

      const urlMatch = pickBestHnUrl(extractedUrls);
      const emailMatch = clean.match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i)?.[0];
      const hnLink = `https://news.ycombinator.com/item?id=${comment.id}`;

      jobs.push({
        externalId: String(comment.id),
        title: title.slice(0, 140),
        company: company.slice(0, 100),
        location: location.slice(0, 80),
        remoteFlag: isRemote,
        description: clean,
        postedAt: comment.created_at,
        source: this.id,
        url: urlMatch || hnLink,
        applyUrl: urlMatch || (emailMatch ? `mailto:${emailMatch}` : hnLink),
        applyEmail: emailMatch,
        applyMethod: emailMatch && !urlMatch ? 'email' : 'external_form',
      });
    }

    return jobs;
  }
}

export class ArbeitnowConnector implements Connector {
  readonly id = 'arbeitnow';
  readonly name = 'Arbeitnow Job Board API';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const res = await conditionalFetchJson<{
      data?: Array<{
        slug: string;
        company_name: string;
        title: string;
        description: string;
        remote: boolean;
        url: string;
        location?: string;
        created_at?: number;
      }>;
    }>('https://www.arbeitnow.com/api/job-board-api', {
      etag: query.etag,
      lastModified: query.lastModified,
      fetchFn: query.fetchFn,
    });

    query.onHttpCacheUpdate?.({
      targetKey: this.id,
      etag: res.etag,
      lastModified: res.lastModified,
      notModified: res.notModified,
    });

    if (res.notModified || !res.data?.data) return [];

    return res.data.data
      .filter((j) => {
        const posted = j.created_at ? j.created_at * 1000 : null;
        if (since && posted && posted < since.getTime()) return false;
        if (!matchesQueryTerms(`${j.title} ${j.description}`, query.keywords)) return false;
        return matchesLocationQuery(
          j.location || (j.remote ? 'Remote' : 'Europe'),
          Boolean(j.remote),
          query.location,
          query.remoteOnly
        );
      })
      .slice(0, 60)
      .map((j) => ({
        externalId: j.slug,
        title: j.title,
        company: j.company_name,
        location: j.location || (j.remote ? 'Remote' : 'Europe'),
        remoteFlag: j.remote,
        remoteType: j.remote ? 'remote' : 'onsite',
        description: j.description,
        postedAt: j.created_at ? new Date(j.created_at * 1000).toISOString() : undefined,
        source: this.id,
        url: j.url,
        applyUrl: j.url,
        applyMethod: 'external_form',
        raw: j as unknown as Record<string, unknown>,
      }));
  }
}

export class AdzunaConnector implements Connector {
  readonly id = 'adzuna';
  readonly name = 'Adzuna Free API';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = true;

  async fetchNew(_since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const appId = query.credentials?.adzunaAppId;
    const appKey = query.credentials?.adzunaAppKey;
    if (!appId || !appKey) {
      query.onStatusNote?.('Adzuna skipped: configure free ADZUNA_APP_ID and ADZUNA_APP_KEY in Settings.');
      return [];
    }

    const country = /\b(india|bangalore|bengaluru|mumbai|delhi|hyderabad|pune)\b/i.test(
      query.location ?? ''
    )
      ? 'in'
      : 'us';
    const what = encodeURIComponent(query.keywords || 'software engineer');
    const url = `https://api.adzuna.com/v1/api/jobs/${country}/search/1?app_id=${encodeURIComponent(appId)}&app_key=${encodeURIComponent(appKey)}&results_per_page=30&what=${what}`;

    const res = await conditionalFetchJson<{
      results?: Array<{
        id: string;
        title: string;
        company?: { display_name?: string };
        location?: { display_name?: string };
        description?: string;
        redirect_url: string;
        created?: string;
        salary_min?: number;
        salary_max?: number;
      }>;
    }>(url, { fetchFn: query.fetchFn });

    if (!res.data?.results) return [];
    return res.data.results.map((j) => ({
      externalId: String(j.id),
      title: j.title,
      company: j.company?.display_name || 'Adzuna Employer',
      location: j.location?.display_name || '',
      description: j.description || '',
      salaryMin: j.salary_min ?? null,
      salaryMax: j.salary_max ?? null,
      salary:
        j.salary_min && j.salary_max
          ? `${Math.round(j.salary_min)} - ${Math.round(j.salary_max)}`
          : '',
      postedAt: j.created,
      source: this.id,
      url: j.redirect_url,
      applyUrl: j.redirect_url,
      applyMethod: 'external_form',
      raw: j as unknown as Record<string, unknown>,
    }));
  }
}

export class JoobleConnector implements Connector {
  readonly id = 'jooble';
  readonly name = 'Jooble Free API';
  readonly kind = 'aggregator' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = true;

  async fetchNew(_since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const apiKey = query.credentials?.joobleApiKey;
    if (!apiKey) {
      query.onStatusNote?.('Jooble skipped: configure free JOOBLE_API_KEY in Settings.');
      return [];
    }

    const res = await conditionalFetchJson<{
      jobs?: Array<{
        id?: string | number;
        title: string;
        company?: string;
        location?: string;
        snippet?: string;
        salary?: string;
        link: string;
        updated?: string;
      }>;
    }>(`https://jooble.org/api/${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        keywords: query.keywords || 'software engineer',
        location: query.location || '',
      }),
      fetchFn: query.fetchFn,
    });

    if (!res.data?.jobs) return [];
    return res.data.jobs.map((j) => ({
      externalId: String(j.id ?? j.link),
      title: j.title,
      company: j.company || 'Jooble Employer',
      location: j.location || '',
      description: j.snippet || '',
      salary: j.salary || '',
      postedAt: j.updated,
      source: this.id,
      url: j.link,
      applyUrl: j.link,
      applyMethod: 'external_form',
      raw: j as unknown as Record<string, unknown>,
    }));
  }
}
