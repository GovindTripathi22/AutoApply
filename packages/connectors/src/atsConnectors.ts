import type { AtsProviderType } from '@autoapply/shared';
import { conditionalFetchJson } from './http';
import { matchesLocationQuery } from './normalize';
import type { CompanyBoardTarget, Connector, ConnectorQuery, RawJob } from './types';

function matchesKeywords(job: { title: string; description: string }, keywords: string): boolean {
  const cleaned = keywords
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b(?:github|linkedin|gitlab)\.com\/\S+/gi, ' ')
    .trim()
    .toLowerCase();
  if (!cleaned) return true;
  const terms = cleaned
    .split(/[\s,/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !['the', 'and', 'for', 'with', 'role', 'job'].includes(t));
  if (terms.length === 0) return true;
  const hay = `${job.title} ${job.description}`.toLowerCase();
  return terms.some((t) => hay.includes(t));
}

function isAfterSince(postedAt: string | undefined, since: Date | null): boolean {
  if (!since || !postedAt) return true;
  const ts = Date.parse(postedAt);
  if (Number.isNaN(ts)) return true;
  return ts >= since.getTime();
}

export class GreenhouseConnector implements Connector {
  readonly id = 'greenhouse';
  readonly name = 'Greenhouse Public Boards';
  readonly kind = 'ats' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = (query.companyTargets ?? []).filter((t) => t.atsType === 'greenhouse');
    const results: RawJob[] = [];

    for (const target of targets) {
      try {
        const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(target.slug)}/jobs?content=true`;
        const res = await conditionalFetchJson<{
          jobs?: Array<{
            id: number;
            title: string;
            absolute_url: string;
            location?: { name?: string };
            content?: string;
            updated_at?: string;
          }>;
        }>(url, {
          etag: target.etag,
          lastModified: target.lastModified,
          fetchFn: query.fetchFn,
        });

        query.onHttpCacheUpdate?.({
          targetKey: `greenhouse:${target.slug}`,
          etag: res.etag,
          lastModified: res.lastModified,
          notModified: res.notModified,
        });

        if (res.notModified || !res.data?.jobs) continue;
        let addedForCompany = 0;
        for (const job of res.data.jobs) {
          const description = job.content ?? '';
          const loc = job.location?.name ?? '';
          const isRemote = /\bremote\b/i.test(`${loc} ${job.title}`);
          if (!matchesKeywords({ title: job.title, description }, query.keywords)) continue;
          if (!matchesLocationQuery(loc, isRemote, query.location, query.remoteOnly)) continue;
          if (!isAfterSince(job.updated_at, since)) continue;
          results.push({
            externalId: String(job.id),
            title: job.title,
            company: target.companyName,
            location: loc,
            remoteFlag: isRemote,
            description,
            postedAt: job.updated_at,
            source: this.id,
            url: job.absolute_url,
            applyUrl: job.absolute_url,
            applyMethod: 'external_form',
            raw: job as unknown as Record<string, unknown>,
          });
          addedForCompany++;
          if (addedForCompany >= 25) break;
        }
      } catch (err) {
        console.debug(`[greenhouse:${target.slug}] board fetch skipped:`, err instanceof Error ? err.message : String(err));
      }
    }

    return results;
  }
}

export class LeverConnector implements Connector {
  readonly id = 'lever';
  readonly name = 'Lever Postings API';
  readonly kind = 'ats' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = (query.companyTargets ?? []).filter((t) => t.atsType === 'lever');
    const results: RawJob[] = [];

    for (const target of targets) {
      try {
        const url = `https://api.lever.co/v0/postings/${encodeURIComponent(target.slug)}?mode=json`;
        const res = await conditionalFetchJson<
          Array<{
            id: string;
            text: string;
            hostedUrl: string;
            applyUrl?: string;
            createdAt?: number;
            descriptionPlain?: string;
            description?: string;
            categories?: { location?: string; commitment?: string; team?: string };
            lists?: Array<{ text: string; content: string }>;
            workplaceType?: string;
          }>
        >(url, {
          etag: target.etag,
          lastModified: target.lastModified,
          fetchFn: query.fetchFn,
        });

        query.onHttpCacheUpdate?.({
          targetKey: `lever:${target.slug}`,
          etag: res.etag,
          lastModified: res.lastModified,
          notModified: res.notModified,
        });

        if (res.notModified || !Array.isArray(res.data)) continue;
        let added = 0;
        for (const job of res.data) {
          const listHtml = (job.lists ?? [])
            .map((l) => `<h3>${l.text}</h3>${l.content}`)
            .join('\n');
          const description = `${job.descriptionPlain || job.description || ''}\n${listHtml}`;
          const postedAt = job.createdAt ? new Date(job.createdAt).toISOString() : undefined;
          const loc = job.categories?.location ?? '';
          const isRemote = job.workplaceType === 'remote' || /\bremote\b/i.test(loc);
          if (!matchesKeywords({ title: job.text, description }, query.keywords)) continue;
          if (!matchesLocationQuery(loc, isRemote, query.location, query.remoteOnly)) continue;
          if (!isAfterSince(postedAt, since)) continue;

          results.push({
            externalId: job.id,
            title: job.text,
            company: target.companyName,
            location: loc,
            remoteType:
              job.workplaceType === 'remote'
                ? 'remote'
                : job.workplaceType === 'hybrid'
                  ? 'hybrid'
                  : job.workplaceType === 'onsite'
                    ? 'onsite'
                    : 'unknown',
            remoteFlag: isRemote,
            description,
            postedAt,
            source: this.id,
            url: job.hostedUrl,
            applyUrl: job.applyUrl ?? job.hostedUrl,
            applyMethod: 'external_form',
            raw: job as unknown as Record<string, unknown>,
          });
          added++;
          if (added >= 25) break;
        }
      } catch (err) {
        console.debug(`[lever:${target.slug}] board fetch skipped:`, err instanceof Error ? err.message : String(err));
      }
    }

    return results;
  }
}

export class AshbyConnector implements Connector {
  readonly id = 'ashby';
  readonly name = 'Ashby Public Job Board';
  readonly kind = 'ats' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = (query.companyTargets ?? []).filter((t) => t.atsType === 'ashby');
    const results: RawJob[] = [];

    for (const target of targets) {
      try {
        const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(target.slug)}`;
        const res = await conditionalFetchJson<{
          jobs?: Array<{
            id: string;
            title: string;
            location?: string;
            isRemote?: boolean;
            publishedAt?: string;
            jobUrl?: string;
            applyUrl?: string;
            descriptionHtml?: string;
            descriptionPlain?: string;
          }>;
        }>(url, {
          etag: target.etag,
          lastModified: target.lastModified,
          fetchFn: query.fetchFn,
        });

        query.onHttpCacheUpdate?.({
          targetKey: `ashby:${target.slug}`,
          etag: res.etag,
          lastModified: res.lastModified,
          notModified: res.notModified,
        });

        if (res.notModified || !res.data?.jobs) continue;
        let added = 0;
        for (const job of res.data.jobs) {
          const description = job.descriptionPlain || job.descriptionHtml || '';
          const loc = job.location ?? '';
          const isRemote = Boolean(job.isRemote) || /\bremote\b/i.test(loc);
          if (!matchesKeywords({ title: job.title, description }, query.keywords)) continue;
          if (!matchesLocationQuery(loc, isRemote, query.location, query.remoteOnly)) continue;
          if (!isAfterSince(job.publishedAt, since)) continue;

          results.push({
            externalId: job.id,
            title: job.title,
            company: target.companyName,
            location: loc,
            remoteFlag: isRemote,
            description,
            postedAt: job.publishedAt,
            source: this.id,
            url: job.jobUrl || job.applyUrl || `https://jobs.ashbyhq.com/${target.slug}/${job.id}`,
            applyUrl: job.applyUrl || job.jobUrl,
            applyMethod: 'external_form',
            raw: job as unknown as Record<string, unknown>,
          });
          added++;
          if (added >= 25) break;
        }
      } catch (err) {
        console.debug(`[ashby:${target.slug}] board fetch skipped:`, err instanceof Error ? err.message : String(err));
      }
    }

    return results;
  }
}

export class WorkableConnector implements Connector {
  readonly id = 'workable';
  readonly name = 'Workable Public Jobs';
  readonly kind = 'ats' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = (query.companyTargets ?? []).filter((t) => t.atsType === 'workable');
    const results: RawJob[] = [];

    for (const target of targets) {
      try {
        const url = `https://apply.workable.com/api/v3/accounts/${encodeURIComponent(target.slug)}/jobs`;
        const res = await conditionalFetchJson<{
          results?: Array<{
            id: string;
            shortcode?: string;
            title: string;
            remote?: boolean;
            location?: { city?: string; country?: string; region?: string };
            published?: string;
            description?: string;
            url?: string;
          }>;
        }>(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: query.keywords || '', location: [], department: [] }),
          fetchFn: query.fetchFn,
        });

        if (!res.data?.results) continue;
        for (const job of res.data.results) {
          const loc = [job.location?.city, job.location?.region, job.location?.country]
            .filter(Boolean)
            .join(', ');
          const description = job.description ?? '';
          const isRemote = Boolean(job.remote) || /\bremote\b/i.test(loc);
          if (!matchesKeywords({ title: job.title, description }, query.keywords)) continue;
          if (!matchesLocationQuery(loc, isRemote, query.location, query.remoteOnly)) continue;
          if (!isAfterSince(job.published, since)) continue;
          const jobUrl =
            job.url ||
            `https://apply.workable.com/${encodeURIComponent(target.slug)}/j/${job.shortcode ?? job.id}/`;

          results.push({
            externalId: job.shortcode ?? job.id,
            title: job.title,
            company: target.companyName,
            location: loc,
            remoteFlag: isRemote,
            description,
            postedAt: job.published,
            source: this.id,
            url: jobUrl,
            applyUrl: jobUrl,
            applyMethod: 'external_form',
            raw: job as unknown as Record<string, unknown>,
          });
        }
      } catch (err) {
        console.debug(`[workable:${target.slug}] board fetch skipped:`, err instanceof Error ? err.message : String(err));
      }
    }

    return results;
  }
}

export class SmartRecruitersConnector implements Connector {
  readonly id = 'smartrecruiters';
  readonly name = 'SmartRecruiters Postings API';
  readonly kind = 'ats' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = (query.companyTargets ?? []).filter((t) => t.atsType === 'smartrecruiters');
    const results: RawJob[] = [];

    for (const target of targets) {
      const url = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(target.slug)}/postings`;
      const res = await conditionalFetchJson<{
        content?: Array<{
          id: string;
          name: string;
          releasedDate?: string;
          location?: { city?: string; country?: string; remote?: boolean };
          ref?: string;
          jobAd?: {
            sections?: {
              jobDescription?: { text?: string };
              qualifications?: { text?: string };
            };
          };
        }>;
      }>(url, {
        etag: target.etag,
        lastModified: target.lastModified,
        fetchFn: query.fetchFn,
      });

      query.onHttpCacheUpdate?.({
        targetKey: `smartrecruiters:${target.slug}`,
        etag: res.etag,
        lastModified: res.lastModified,
        notModified: res.notModified,
      });

      if (res.notModified || !res.data?.content) continue;
      for (const job of res.data.content) {
        const description = [
          job.jobAd?.sections?.jobDescription?.text ?? '',
          job.jobAd?.sections?.qualifications?.text ?? '',
        ]
          .filter(Boolean)
          .join('\n\n');
        const loc = [job.location?.city, job.location?.country].filter(Boolean).join(', ');
        const isRemote = Boolean(job.location?.remote) || /\bremote\b/i.test(loc);
        if (!matchesKeywords({ title: job.name, description }, query.keywords)) continue;
        if (!matchesLocationQuery(loc, isRemote, query.location, query.remoteOnly)) continue;
        if (!isAfterSince(job.releasedDate, since)) continue;

        const jobUrl = `https://jobs.smartrecruiters.com/${encodeURIComponent(target.slug)}/${job.id}`;

        results.push({
          externalId: job.id,
          title: job.name,
          company: target.companyName,
          location: loc,
          remoteFlag: isRemote,
          description,
          postedAt: job.releasedDate,
          source: this.id,
          url: jobUrl,
          applyUrl: jobUrl,
          applyMethod: 'external_form',
          raw: job as unknown as Record<string, unknown>,
        });
      }
    }

    return results;
  }
}

export class RecruiteeConnector implements Connector {
  readonly id = 'recruitee';
  readonly name = 'Recruitee Offers API';
  readonly kind = 'ats' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = (query.companyTargets ?? []).filter((t) => t.atsType === 'recruitee');
    const results: RawJob[] = [];

    for (const target of targets) {
      const url = `https://${encodeURIComponent(target.slug)}.recruitee.com/api/offers/`;
      const res = await conditionalFetchJson<{
        offers?: Array<{
          id: number;
          title: string;
          location?: string;
          remote?: boolean;
          description?: string;
          requirements?: string;
          careers_url?: string;
          careers_apply_url?: string;
          published_at?: string;
        }>;
      }>(url, {
        etag: target.etag,
        lastModified: target.lastModified,
        fetchFn: query.fetchFn,
      });

      query.onHttpCacheUpdate?.({
        targetKey: `recruitee:${target.slug}`,
        etag: res.etag,
        lastModified: res.lastModified,
        notModified: res.notModified,
      });

      if (res.notModified || !res.data?.offers) continue;
      for (const job of res.data.offers) {
        const description = [job.description ?? '', job.requirements ?? '']
          .filter(Boolean)
          .join('\n\n');
        const loc = job.location ?? '';
        const isRemote = Boolean(job.remote) || /\bremote\b/i.test(loc);
        if (!matchesKeywords({ title: job.title, description }, query.keywords)) continue;
        if (!matchesLocationQuery(loc, isRemote, query.location, query.remoteOnly)) continue;
        if (!isAfterSince(job.published_at, since)) continue;

        results.push({
          externalId: String(job.id),
          title: job.title,
          company: target.companyName,
          location: loc,
          remoteFlag: isRemote,
          description,
          postedAt: job.published_at,
          source: this.id,
          url: job.careers_url || `https://${target.slug}.recruitee.com/o/${job.id}`,
          applyUrl: job.careers_apply_url || job.careers_url,
          applyMethod: 'external_form',
          raw: job as unknown as Record<string, unknown>,
        });
      }
    }

    return results;
  }
}

export interface DiscoveredAtsBoard {
  companyName: string;
  atsType: AtsProviderType;
  slug: string;
  careersUrl: string;
  verified: boolean;
  jobCount: number;
}

export function parseAtsUrlCandidate(input: string): DiscoveredAtsBoard | null {
  const trimmed = input.trim();
  const patterns: Array<{
    regex: RegExp;
    atsType: AtsProviderType;
    buildUrl: (slug: string) => string;
  }> = [
    {
      regex: /boards(?:-api)?\.greenhouse\.io\/(?:v1\/boards\/)?([a-z0-9_-]+)/i,
      atsType: 'greenhouse',
      buildUrl: (s) => `https://boards.greenhouse.io/${s}`,
    },
    {
      regex: /jobs\.lever\.co\/([a-z0-9_-]+)/i,
      atsType: 'lever',
      buildUrl: (s) => `https://jobs.lever.co/${s}`,
    },
    {
      regex: /jobs\.ashbyhq\.com\/([a-z0-9_-]+)/i,
      atsType: 'ashby',
      buildUrl: (s) => `https://jobs.ashbyhq.com/${s}`,
    },
    {
      regex: /apply\.workable\.com\/([a-z0-9_-]+)/i,
      atsType: 'workable',
      buildUrl: (s) => `https://apply.workable.com/${s}`,
    },
    {
      regex: /jobs\.smartrecruiters\.com\/([a-z0-9_-]+)/i,
      atsType: 'smartrecruiters',
      buildUrl: (s) => `https://jobs.smartrecruiters.com/${s}`,
    },
    {
      regex: /([a-z0-9_-]+)\.recruitee\.com/i,
      atsType: 'recruitee',
      buildUrl: (s) => `https://${s}.recruitee.com`,
    },
  ];

  for (const p of patterns) {
    const m = trimmed.match(p.regex);
    if (m?.[1]) {
      const slug = m[1].toLowerCase();
      return {
        companyName: slug.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        atsType: p.atsType,
        slug,
        careersUrl: p.buildUrl(slug),
        verified: false,
        jobCount: 0,
      };
    }
  }
  return null;
}

export async function autoDiscoverAtsBoards(
  queryOrUrl: string,
  fetchFn: typeof fetch = fetch
): Promise<DiscoveredAtsBoard[]> {
  const urlMatch = parseAtsUrlCandidate(queryOrUrl);
  const compact = queryOrUrl
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .split('/')[0]
    .replace(/\.(com|io|ai|co|dev|org|net)$/i, '')
    .replace(/[^a-z0-9]+/g, '');
  const hyphen = queryOrUrl
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

  const slugs = Array.from(new Set([urlMatch?.slug, compact, hyphen].filter(Boolean) as string[]));
  const companyLabel =
    urlMatch?.companyName ||
    queryOrUrl
      .trim()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const probes: Array<{ atsType: AtsProviderType; slug: string; probeUrl: string; careersUrl: string; count: (d: unknown) => number }> = [];

  for (const slug of slugs) {
    if (urlMatch) {
      if (urlMatch.atsType === 'greenhouse') {
        probes.push({
          atsType: 'greenhouse',
          slug,
          probeUrl: `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
          careersUrl: `https://boards.greenhouse.io/${slug}`,
          count: (d) => ((d as { jobs?: unknown[] })?.jobs?.length ?? 0),
        });
      } else if (urlMatch.atsType === 'lever') {
        probes.push({
          atsType: 'lever',
          slug,
          probeUrl: `https://api.lever.co/v0/postings/${slug}?mode=json`,
          careersUrl: `https://jobs.lever.co/${slug}`,
          count: (d) => (Array.isArray(d) ? d.length : 0),
        });
      } else if (urlMatch.atsType === 'ashby') {
        probes.push({
          atsType: 'ashby',
          slug,
          probeUrl: `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
          careersUrl: `https://jobs.ashbyhq.com/${slug}`,
          count: (d) => ((d as { jobs?: unknown[] })?.jobs?.length ?? 0),
        });
      } else if (urlMatch.atsType === 'smartrecruiters') {
        probes.push({
          atsType: 'smartrecruiters',
          slug,
          probeUrl: `https://api.smartrecruiters.com/v1/companies/${slug}/postings`,
          careersUrl: `https://jobs.smartrecruiters.com/${slug}`,
          count: (d) => ((d as { content?: unknown[] })?.content?.length ?? 0),
        });
      } else if (urlMatch.atsType === 'recruitee') {
        probes.push({
          atsType: 'recruitee',
          slug,
          probeUrl: `https://${slug}.recruitee.com/api/offers/`,
          careersUrl: `https://${slug}.recruitee.com`,
          count: (d) => ((d as { offers?: unknown[] })?.offers?.length ?? 0),
        });
      }
      break;
    }

    probes.push(
      {
        atsType: 'greenhouse',
        slug,
        probeUrl: `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
        careersUrl: `https://boards.greenhouse.io/${slug}`,
        count: (d) => ((d as { jobs?: unknown[] })?.jobs?.length ?? 0),
      },
      {
        atsType: 'lever',
        slug,
        probeUrl: `https://api.lever.co/v0/postings/${slug}?mode=json`,
        careersUrl: `https://jobs.lever.co/${slug}`,
        count: (d) => (Array.isArray(d) ? d.length : 0),
      },
      {
        atsType: 'ashby',
        slug,
        probeUrl: `https://api.ashbyhq.com/posting-api/job-board/${slug}`,
        careersUrl: `https://jobs.ashbyhq.com/${slug}`,
        count: (d) => ((d as { jobs?: unknown[] })?.jobs?.length ?? 0),
      }
    );
  }

  const detected: DiscoveredAtsBoard[] = [];
  await Promise.all(
    probes.map(async (probe) => {
      try {
        const res = await conditionalFetchJson<unknown>(probe.probeUrl, {
          timeoutMs: 6000,
          fetchFn,
        });
        if (res.status >= 200 && res.status < 300 && res.data) {
          const jobCount = probe.count(res.data);
          detected.push({
            companyName: companyLabel,
            atsType: probe.atsType,
            slug: probe.slug,
            careersUrl: probe.careersUrl,
            verified: true,
            jobCount,
          });
        }
      } catch {
        // Probe miss is expected for non-matching ATS providers
      }
    })
  );

  if (detected.length === 0 && urlMatch) {
    detected.push(urlMatch);
  }

  return detected.sort((a, b) => b.jobCount - a.jobCount);
}

export const DEFAULT_OPEN_ATS_BOARDS: CompanyBoardTarget[] = [
  {
    companyName: 'Vercel',
    atsType: 'greenhouse',
    slug: 'vercel',
    careersUrl: 'https://boards.greenhouse.io/vercel',
  },
  {
    companyName: 'Stripe',
    atsType: 'greenhouse',
    slug: 'stripe',
    careersUrl: 'https://boards.greenhouse.io/stripe',
  },
  {
    companyName: 'Cloudflare',
    atsType: 'greenhouse',
    slug: 'cloudflare',
    careersUrl: 'https://boards.greenhouse.io/cloudflare',
  },
  {
    companyName: 'Databricks',
    atsType: 'greenhouse',
    slug: 'databricks',
    careersUrl: 'https://boards.greenhouse.io/databricks',
  },
  {
    companyName: 'Anthropic',
    atsType: 'greenhouse',
    slug: 'anthropic',
    careersUrl: 'https://boards.greenhouse.io/anthropic',
  },
  {
    companyName: 'Linear',
    atsType: 'ashby',
    slug: 'linear',
    careersUrl: 'https://jobs.ashbyhq.com/linear',
  },
  {
    companyName: 'Perplexity',
    atsType: 'ashby',
    slug: 'perplexity',
    careersUrl: 'https://jobs.ashbyhq.com/perplexity',
  },
  {
    companyName: 'Notion',
    atsType: 'ashby',
    slug: 'notion',
    careersUrl: 'https://jobs.ashbyhq.com/notion',
  },
  {
    companyName: 'Spotify',
    atsType: 'lever',
    slug: 'spotify',
    careersUrl: 'https://jobs.lever.co/spotify',
  },
];

