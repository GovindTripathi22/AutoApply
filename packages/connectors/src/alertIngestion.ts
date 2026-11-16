import * as cheerio from 'cheerio';
import { cleanHtmlToText } from './normalize';
import type { Connector, ConnectorQuery, RawJob } from './types';

function detectAlertOrigin(channel: 'email' | 'telegram' | 'reddit', text: string): string {
  if (channel === 'telegram') return 'alert_telegram';
  if (channel === 'reddit') return 'alert_reddit';
  if (/linkedin\.com/i.test(text)) return 'alert_email_linkedin';
  if (/naukri\.com/i.test(text)) return 'alert_email_naukri';
  if (/indeed\.com/i.test(text)) return 'alert_email_indeed';
  return 'alert_email';
}

/**
 * Parses job alerts from LinkedIn/Naukri/Indeed alert emails (HTML or plain text),
 * Telegram channel messages, or Reddit job posts / RSS XML.
 */
export function parseJobAlertContent(params: {
  channel: 'email' | 'telegram' | 'reddit';
  rawText: string;
  sourceLabel?: string;
}): RawJob[] {
  const { channel, rawText, sourceLabel } = params;
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const originSource = detectAlertOrigin(channel, trimmed);
  const jobs: RawJob[] = [];

  // 1. Reddit / RSS / Atom XML feed detection
  if (/<(feed|rss)\b/i.test(trimmed)) {
    const $ = cheerio.load(trimmed, { xmlMode: true });
    $('item, entry').each((_, el) => {
      const title = $(el).find('title').first().text().trim();
      const link =
        $(el).find('link').attr('href') || $(el).find('link').first().text().trim();
      const content =
        $(el).find('content, description, summary').first().text().trim() || title;
      const updated = $(el).find('updated, pubDate').first().text().trim();

      if (!title || /\[for hire\]/i.test(title)) return;
      const companyMatch = title.match(/\bat\s+([^-|(\[]+)/i);
      jobs.push({
        externalId: link || title,
        title: title.replace(/^\[hiring\]\s*/i, '').trim(),
        company: companyMatch?.[1]?.trim() || sourceLabel || 'Reddit Hiring Post',
        location: /\bremote\b/i.test(`${title} ${content}`) ? 'Remote' : 'Unspecified',
        remoteFlag: /\bremote\b/i.test(`${title} ${content}`),
        description: cleanHtmlToText(content),
        postedAt: updated ? new Date(updated).toISOString() : undefined,
        source: originSource,
        url: link || `https://reddit.com/r/forhire`,
        applyUrl: link || `https://reddit.com/r/forhire`,
        applyMethod: 'external_form',
      });
    });
    if (jobs.length > 0) return jobs;
  }

  // 2. HTML email alerts (LinkedIn / Naukri / Indeed digest links)
  if (/<[a-z][\s\S]*>/i.test(trimmed)) {
    const $ = cheerio.load(trimmed);
    const seen = new Set<string>();
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href')?.trim() || '';
      const text = $(el).text().replace(/\s+/g, ' ').trim();
      if (!href.startsWith('http') || text.length < 4 || text.length > 140) return;
      if (/unsubscribe|preferences|privacy|manage alerts|view all jobs/i.test(text)) return;

      const isJobLink =
        /(linkedin\.com\/.*jobs\/view|naukri\.com\/job-listings|indeed\.com\/viewjob|apply|job)/i.test(
          href
        ) ||
        /\b(engineer|developer|architect|scientist|manager|analyst|lead|intern)\b/i.test(text);
      if (!isJobLink || seen.has(href)) return;
      seen.add(href);

      const containerText = $(el)
        .closest('tr, td, div, li, p')
        .text()
        .replace(/\s+/g, ' ')
        .trim();

      const parts = containerText
        .replace(text, '')
        .split(/[·•|\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2 && s.length <= 80);

      jobs.push({
        externalId: href,
        title: text,
        company: parts[0] || sourceLabel || 'Alert Employer',
        location: parts[1] || (/\bremote\b/i.test(containerText) ? 'Remote' : 'Unspecified'),
        remoteFlag: /\bremote\b/i.test(containerText),
        description: containerText || text,
        source: originSource,
        url: href,
        applyUrl: href,
        applyMethod: /linkedin|naukri|indeed/i.test(href) ? 'easy_apply' : 'external_form',
      });
    });
    if (jobs.length > 0) return jobs;
  }

  // 3. Plain-text email / Telegram / Reddit alert blocks
  const blocks = trimmed
    .split(/\n{2,}|^-{3,}$/m)
    .map((b) => b.trim())
    .filter((b) => b.length >= 12);

  for (const block of blocks) {
    const urlMatch = block.match(/https?:\/\/[^\s)>]+/i)?.[0] || '';
    const emailMatch = block.match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i)?.[0] || '';
    if (!urlMatch && !emailMatch && !/\b(hiring|role|engineer|developer|remote|salary|ctc|apply)\b/i.test(block)) {
      continue;
    }

    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const headline = lines[0].replace(/^\[hiring\]\s*/i, '');
    const atSplit = headline.split(/\s+@\s+|\s+at\s+|\s+-\s+|\s+\|\s+/i);
    const title = atSplit[0]?.trim() || 'Alert Opportunity';
    const company = atSplit[1]?.trim() || sourceLabel || `${channel.toUpperCase()} Job Alert`;
    const explicitLocLine = lines
      .slice(1)
      .find((l) => /^location[:\s]/i.test(l))
      ?.replace(/^location[:\s]+/i, '')
      .trim();
    const locTokenMatch = block.match(
      /\b(Remote|Hybrid|Bangalore|Bengaluru|San Francisco|New York|London|Berlin|India|USA)\b/i
    )?.[1];
    const location =
      atSplit[2]?.trim() ||
      explicitLocLine ||
      locTokenMatch ||
      'Unspecified';

    jobs.push({
      externalId: urlMatch || `${channel}:${title}:${company}`,
      title: title.slice(0, 140),
      company: company.slice(0, 100),
      location: location.slice(0, 100),
      remoteFlag: /\bremote\b/i.test(block),
      description: block,
      source: originSource,
      url: urlMatch || (emailMatch ? `mailto:${emailMatch}` : `alert://${channel}/${encodeURIComponent(title)}`),
      applyUrl: urlMatch || (emailMatch ? `mailto:${emailMatch}` : ''),
      applyEmail: emailMatch,
      applyMethod: emailMatch && !urlMatch ? 'email' : 'external_form',
    });
  }

  return jobs;
}

export class AlertIngestionConnector implements Connector {
  readonly id = 'alert_ingest';
  readonly name = 'Email / Telegram / Reddit Alerts';
  readonly kind = 'alert_ingest' as const;
  readonly tier = 'aggregator' as const;
  readonly requiresAuthOrKey = false;

  async fetchNew(_since: Date | null, query: ConnectorQuery): Promise<RawJob[]> {
    const inputs = query.alertInputs ?? [];
    const results: RawJob[] = [];
    for (const item of inputs) {
      results.push(...parseJobAlertContent(item));
    }
    return results;
  }
}
