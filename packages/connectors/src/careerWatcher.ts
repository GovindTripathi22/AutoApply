import crypto from 'crypto';
import * as cheerio from 'cheerio';
import { conditionalFetch } from './http';
import type { CareerPageWatchTarget, Connector, ConnectorQuery, RawJob } from './types';

export interface WatchedPostingSnapshotItem {
  url: string;
  title: string;
  company: string;
  location: string;
  description: string;
  salary?: string;
  postedAt?: string;
}

function collectJsonLdJobPostings($: cheerio.CheerioAPI): WatchedPostingSnapshotItem[] {
  const found: WatchedPostingSnapshotItem[] = [];

  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj['@graph'])) {
      visit(obj['@graph']);
    }
    const typeVal = obj['@type'];
    const isJob =
      typeVal === 'JobPosting' ||
      (Array.isArray(typeVal) && typeVal.includes('JobPosting'));

    if (isJob && typeof obj.title === 'string') {
      const org = obj.hiringOrganization as Record<string, unknown> | undefined;
      const loc = obj.jobLocation as Record<string, unknown> | Array<Record<string, unknown>> | undefined;
      const firstLoc = Array.isArray(loc) ? loc[0] : loc;
      const addr = (firstLoc?.address as Record<string, unknown> | undefined) ?? {};
      const locationStr = [addr.addressLocality, addr.addressRegion, addr.addressCountry]
        .filter((v) => typeof v === 'string' && v.trim())
        .join(', ');

      const url = typeof obj.url === 'string' ? obj.url : '';
      found.push({
        url,
        title: obj.title,
        company: typeof org?.name === 'string' ? org.name : '',
        location: locationStr || (obj.jobLocationType === 'TELECOMMUTE' ? 'Remote' : ''),
        description: typeof obj.description === 'string' ? obj.description : obj.title,
        postedAt: typeof obj.datePosted === 'string' ? obj.datePosted : undefined,
      });
    }
  };

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      visit(JSON.parse(raw));
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  });

  return found;
}

export function extractPostingsFromCareerHtml(
  html: string,
  pageUrl: string,
  fallbackCompany: string
): WatchedPostingSnapshotItem[] {
  const $ = cheerio.load(html);
  const jsonLd = collectJsonLdJobPostings($).map((item) => ({
    ...item,
    url: item.url ? new URL(item.url, pageUrl).toString() : pageUrl,
    company: item.company || fallbackCompany,
  }));

  if (jsonLd.length > 0) {
    return jsonLd;
  }

  const seen = new Set<string>();
  const domJobs: WatchedPostingSnapshotItem[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href')?.trim();
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (!href || text.length < 4 || text.length > 140) return;

    const looksLikeJobLink =
      /(job|career|opening|position|role|apply|greenhouse|lever|ashby|workable)/i.test(href) ||
      /\b(engineer|developer|designer|manager|analyst|scientist|architect|intern)\b/i.test(text);

    if (!looksLikeJobLink) return;
    let resolved = '';
    try {
      const parsedUrl = new URL(href, pageUrl);
      const baseHost = new URL(pageUrl).hostname.replace(/^www\./, '');
      const linkHost = parsedUrl.hostname.replace(/^www\./, '');
      const isKnownAts = /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|recruitee\.com|bamboohr\.com|myworkdayjobs\.com)$/i.test(
        linkHost
      );
      const isNonJobExternal =
        /(substack\.com|medium\.com|youtube\.com|youtu\.be|twitter\.com|x\.com|github\.com|pragmaticengineer\.com|linkedin\.com\/company)/i.test(
          parsedUrl.href
        ) || (linkHost !== baseHost && !isKnownAts);
      if (isNonJobExternal) return;
      resolved = parsedUrl.toString();
    } catch {
      return;
    }
    if (seen.has(resolved)) return;
    seen.add(resolved);

    const parentText = $(el).closest('li, tr, article, div').text().replace(/\s+/g, ' ').trim();
    domJobs.push({
      url: resolved,
      title: text,
      company: fallbackCompany,
      location: /\bremote\b/i.test(parentText) ? 'Remote' : 'Unspecified',
      description: parentText.slice(0, 600) || text,
    });
  });

  return domJobs.slice(0, 80);
}

export function diffCareerSnapshots(
  previousSnapshotJson: string | undefined,
  currentItems: WatchedPostingSnapshotItem[]
): {
  added: WatchedPostingSnapshotItem[];
  disappearedUrls: string[];
  snapshotHash: string;
  snapshotJson: string;
} {
  let prevMap: Record<string, WatchedPostingSnapshotItem> = {};
  if (previousSnapshotJson) {
    try {
      prevMap = JSON.parse(previousSnapshotJson) as Record<string, WatchedPostingSnapshotItem>;
    } catch {
      prevMap = {};
    }
  }

  const nextMap: Record<string, WatchedPostingSnapshotItem> = {};
  const added: WatchedPostingSnapshotItem[] = [];

  for (const item of currentItems) {
    const key = `${item.url}|${item.title}`.toLowerCase();
    nextMap[key] = item;
    if (!prevMap[key]) {
      added.push(item);
    }
  }

  const disappearedUrls: string[] = [];
  for (const [key, prev] of Object.entries(prevMap)) {
    if (!nextMap[key] && prev.url) {
      disappearedUrls.push(prev.url);
    }
  }

  const snapshotJson = JSON.stringify(nextMap);
  const snapshotHash = crypto.createHash('sha256').update(snapshotJson).digest('hex').slice(0, 24);
  return { added, disappearedUrls, snapshotHash, snapshotJson };
}

export class CareerPageWatcherConnector implements Connector {
  readonly id = 'career_watcher';
  readonly name = 'Generic Career Page Watcher';
  readonly kind = 'watcher' as const;
  readonly tier = 'fast' as const;
  readonly requiresAuthOrKey = false;

  async fetchTarget(target: CareerPageWatchTarget, query: ConnectorQuery): Promise<RawJob[]> {
    const res = await conditionalFetch(target.url, { fetchFn: query.fetchFn });
    if (res.status === 404 || res.status === 410 || !res.bodyText.trim()) {
      return [];
    }

    const items = extractPostingsFromCareerHtml(res.bodyText, target.url, target.label);
    const diff = diffCareerSnapshots(target.lastSnapshotJson, items);

    query.onWatcherSnapshot?.({
      id: target.id,
      snapshotHash: diff.snapshotHash,
      snapshotJson: diff.snapshotJson,
      disappearedUrls: diff.disappearedUrls,
    });

    return diff.added.map((item) => ({
      externalId: `${target.id}:${item.url}:${item.title}`,
      title: item.title,
      company: item.company || target.label,
      location: item.location,
      remoteFlag: /\bremote\b/i.test(`${item.location} ${item.title}`),
      description: item.description,
      salary: item.salary,
      postedAt: item.postedAt,
      source: this.id,
      url: item.url,
      applyUrl: item.url,
      applyMethod: 'external_form',
    }));
  }

  async fetchNew(_since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const targets = query.watcherTargets ?? [];
    const out: RawJob[] = [];
    for (const target of targets) {
      const jobs = await this.fetchTarget(target, query);
      out.push(...jobs);
    }
    return out;
  }
}
