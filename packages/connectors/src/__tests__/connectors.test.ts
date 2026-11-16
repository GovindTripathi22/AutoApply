import { describe, expect, it } from 'vitest';
import {
  ArbeitnowConnector,
  AshbyConnector,
  CareerPageWatcherConnector,
  GreenhouseConnector,
  HnWhoIsHiringConnector,
  LeverConnector,
  PlaywrightJobSearchConnector,
  RemoteOkConnector,
  RemotiveConnector,
  WeWorkRemotelyConnector,
  autoDiscoverAtsBoards,
  isFuzzyDuplicateJob,
  normalizeRawJob,
  parseAtsUrlCandidate,
  parseJobAlertContent,
  BROWSER_CONNECTOR_SPECS,
} from '../index';

describe('Phase 2 Connectors & Normalization', () => {
  it('normalizes URLs, computes deterministic jobHash, cleans HTML, parses salary & apply method', () => {
    const job = normalizeRawJob({
      title: 'Senior Full-Stack Engineer',
      company: 'Acme Labs, Inc.',
      location: 'San Francisco, CA (Remote)',
      description:
        '<h2>Requirements</h2><ul><li>5+ years TypeScript and React</li><li>SQLite or PostgreSQL</li></ul><p>Email jobs@acmelabs.dev</p>',
      salary: '$140k - $180k',
      url: 'https://boards.greenhouse.io/acmelabs/jobs/101/?utm_source=linkedin&ref=abc',
      source: 'greenhouse',
    });

    expect(job.canonicalUrl).toBe('https://boards.greenhouse.io/acmelabs/jobs/101');
    expect(job.jobHash).toHaveLength(32);
    expect(job.remoteFlag).toBe(true);
    expect(job.salaryMin).toBe(140000);
    expect(job.salaryMax).toBe(180000);
    expect(job.applyEmail).toBe('jobs@acmelabs.dev');
    expect(job.requirements.length).toBeGreaterThanOrEqual(1);

    const sameHash = normalizeRawJob({
      title: 'Senior Full-Stack Engineer',
      company: 'Acme Labs',
      location: 'Remote',
      description: 'Same role',
      url: 'https://boards.greenhouse.io/acmelabs/jobs/101/',
      source: 'greenhouse',
    });
    expect(sameHash.jobHash).toBe(job.jobHash);
  });

  it('deduplicates across sources using fuzzy matching on company + title + location', () => {
    expect(
      isFuzzyDuplicateJob(
        {
          title: 'Senior Backend Engineer (Go / TypeScript)',
          company: 'Linear Inc',
          location: 'Remote - US',
          canonicalUrl: 'https://remoteok.com/l/999',
        },
        {
          title: 'Senior Backend Engineer (Go / TypeScript)',
          company: 'Linear',
          location: 'Remote',
          canonicalUrl: 'https://jobs.ashbyhq.com/linear/123',
        }
      )
    ).toBe(true);

    expect(
      isFuzzyDuplicateJob(
        {
          title: 'Staff ML Engineer',
          company: 'Stripe',
          location: 'London',
          canonicalUrl: 'https://stripe.com/jobs/1',
        },
        {
          title: 'Junior Frontend Engineer',
          company: 'Stripe',
          location: 'San Francisco',
          canonicalUrl: 'https://stripe.com/jobs/2',
        }
      )
    ).toBe(false);
  });

  it('fetches ATS connectors with ETag conditional caching and auto-discovers ATS slugs', async () => {
    let seenIfNoneMatch: string | null = null;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenIfNoneMatch = headers.get('if-none-match');

      if (seenIfNoneMatch === '"etag-v1"') {
        return {
          status: 304,
          ok: false,
          headers: new Headers({ etag: '"etag-v1"' }),
          text: async () => '',
        } as unknown as Response;
      }
      if (url.includes('boards-api.greenhouse.io/v1/boards/acme')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 55,
                title: 'TypeScript Engineer',
                absolute_url: 'https://boards.greenhouse.io/acme/jobs/55',
                location: { name: 'Remote' },
                content: '<p>Build React and Node.js systems.</p>',
                updated_at: '2026-11-15T10:00:00Z',
              },
            ],
          }),
          { status: 200, headers: { etag: '"etag-v1"' } }
        );
      }
      if (url.includes('api.lever.co/v0/postings/acme')) {
        return new Response(
          JSON.stringify([
            {
              id: 'lev-1',
              text: 'Platform Engineer',
              hostedUrl: 'https://jobs.lever.co/acme/lev-1',
              workplaceType: 'remote',
              descriptionPlain: 'Docker, Kubernetes, TypeScript',
              categories: { location: 'Remote' },
            },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('api.ashbyhq.com/posting-api/job-board/acme')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 'ash-1',
                title: 'AI Systems Engineer',
                isRemote: true,
                location: 'Remote',
                jobUrl: 'https://jobs.ashbyhq.com/acme/ash-1',
                descriptionPlain: 'LLM pipelines in Python & TypeScript',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    const gh = new GreenhouseConnector();
    let capturedEtag: string | null = null;
    const first = await gh.fetchNew(null, {
      keywords: 'TypeScript',
      companyTargets: [{ companyName: 'Acme', atsType: 'greenhouse', slug: 'acme' }],
      fetchFn: mockFetch,
      onHttpCacheUpdate: (info) => {
        capturedEtag = info.etag;
      },
    });
    expect(first).toHaveLength(1);
    expect(capturedEtag).toBe('"etag-v1"');

    // Conditional 304 returns 0 new jobs
    const second = await gh.fetchNew(null, {
      keywords: 'TypeScript',
      companyTargets: [
        { companyName: 'Acme', atsType: 'greenhouse', slug: 'acme', etag: capturedEtag },
      ],
      fetchFn: mockFetch,
    });
    expect(seenIfNoneMatch).toBe('"etag-v1"');
    expect(second).toHaveLength(0);

    const leverJobs = await new LeverConnector().fetchNew(null, {
      keywords: 'Platform',
      companyTargets: [{ companyName: 'Acme', atsType: 'lever', slug: 'acme' }],
      fetchFn: mockFetch,
    });
    expect(leverJobs).toHaveLength(1);

    const ashbyJobs = await new AshbyConnector().fetchNew(null, {
      keywords: 'AI',
      companyTargets: [{ companyName: 'Acme', atsType: 'ashby', slug: 'acme' }],
      fetchFn: mockFetch,
    });
    expect(ashbyJobs).toHaveLength(1);

    expect(parseAtsUrlCandidate('https://jobs.lever.co/netlify')?.slug).toBe('netlify');
    const discovered = await autoDiscoverAtsBoards('acme', mockFetch);
    expect(discovered.some((d) => d.atsType === 'greenhouse' && d.verified)).toBe(true);
  });

  it('fetches free aggregator APIs (RemoteOK, Remotive, WeWorkRemotely RSS, HN Algolia, Arbeitnow)', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('remoteok.com/api')) {
        return new Response(
          JSON.stringify([
            { legal: 'notice' },
            {
              id: 'rok-1',
              position: 'Full Stack TypeScript Developer',
              company: 'RemoteCo',
              location: 'Worldwide',
              description: 'React + SQLite',
              url: 'https://remoteok.com/remote-jobs/rok-1',
            },
          ])
        );
      }
      if (url.includes('remotive.com/api')) {
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 99,
                title: 'Senior React Engineer',
                company_name: 'RemotiveOrg',
                candidate_required_location: 'Remote',
                url: 'https://remotive.com/jobs/99',
                description: 'TypeScript + Node.js',
              },
            ],
          })
        );
      }
      if (url.includes('weworkremotely.com')) {
        return new Response(
          `<rss><channel><item><title>Vanta: Staff TypeScript Engineer</title><link>https://weworkremotely.com/jobs/1</link><description>TypeScript and Postgres</description><region>Anywhere</region></item></channel></rss>`
        );
      }
      if (url.includes('hn.algolia.com/api/v1/search_by_date')) {
        return new Response(JSON.stringify({ hits: [{ objectID: '420001' }] }));
      }
      if (url.includes('hn.algolia.com/api/v1/items/420001')) {
        return new Response(
          JSON.stringify({
            children: [
              {
                id: 420099,
                text: 'Acme AI | Senior TypeScript Engineer | Remote | https://acme.ai/jobs Email founder@acme.ai',
              },
            ],
          })
        );
      }
      if (url.includes('arbeitnow.com')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                slug: 'arb-1',
                company_name: 'EuroTech',
                title: 'Backend TypeScript Engineer',
                description: 'Node.js, Docker',
                remote: true,
                url: 'https://www.arbeitnow.com/jobs/arb-1',
              },
            ],
          })
        );
      }
      return new Response('', { status: 404 });
    };

    const query = { keywords: 'TypeScript', fetchFn: mockFetch };
    expect(await new RemoteOkConnector().fetchNew(null, query)).toHaveLength(1);
    expect(await new RemotiveConnector().fetchNew(null, query)).toHaveLength(1);
    expect(await new WeWorkRemotelyConnector().fetchNew(null, query)).toHaveLength(1);
    const hnJobs = await new HnWhoIsHiringConnector().fetchNew(null, query);
    expect(hnJobs).toHaveLength(1);
    expect(hnJobs[0].company).toBe('Acme AI');
    expect(await new ArbeitnowConnector().fetchNew(null, query)).toHaveLength(1);
  });

  it('diffs JSON-LD JobPosting career pages and parses Email / Telegram / Reddit job alerts', async () => {
    let pageVersion = 1;
    const mockFetch: typeof fetch = async () => {
      const jsonLd =
        pageVersion === 1
          ? [
              {
                '@type': 'JobPosting',
                title: 'Founding TypeScript Engineer',
                url: '/careers/founding-ts',
                hiringOrganization: { name: 'BuildCo' },
                jobLocationType: 'TELECOMMUTE',
                description: 'Own Electron & React app.',
              },
            ]
          : [
              {
                '@type': 'JobPosting',
                title: 'Staff ML Engineer',
                url: '/careers/staff-ml',
                hiringOrganization: { name: 'BuildCo' },
                jobLocationType: 'TELECOMMUTE',
                description: 'PyTorch & RAG.',
              },
            ];

      return new Response(
        `<html><head><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head><body></body></html>`,
        { status: 200 }
      );
    };

    const watcher = new CareerPageWatcherConnector();
    let savedSnapshot = '{}';
    let disappeared: string[] = [];

    const first = await watcher.fetchTarget(
      { id: 1, label: 'BuildCo', url: 'https://buildco.dev/careers', lastSnapshotJson: savedSnapshot },
      {
        keywords: '',
        fetchFn: mockFetch,
        onWatcherSnapshot: (s) => {
          savedSnapshot = s.snapshotJson;
          disappeared = s.disappearedUrls;
        },
      }
    );
    expect(first).toHaveLength(1);
    expect(first[0].url).toBe('https://buildco.dev/careers/founding-ts');
    expect(disappeared).toHaveLength(0);

    pageVersion = 2;
    const second = await watcher.fetchTarget(
      { id: 1, label: 'BuildCo', url: 'https://buildco.dev/careers', lastSnapshotJson: savedSnapshot },
      {
        keywords: '',
        fetchFn: mockFetch,
        onWatcherSnapshot: (s) => {
          savedSnapshot = s.snapshotJson;
          disappeared = s.disappearedUrls;
        },
      }
    );
    expect(second).toHaveLength(1);
    expect(second[0].title).toBe('Staff ML Engineer');
    expect(disappeared).toEqual(['https://buildco.dev/careers/founding-ts']);

    const emailJobs = parseJobAlertContent({
      channel: 'email',
      rawText: `Senior Node Engineer at ScaleAI\nRemote · TypeScript · Apply at https://www.linkedin.com/jobs/view/12345`,
    });
    expect(emailJobs).toHaveLength(1);
    expect(emailJobs[0].source).toBe('alert_email_linkedin');

    const redditJobs = parseJobAlertContent({
      channel: 'reddit',
      rawText: `<feed><entry><title>[Hiring] Backend TypeScript Dev at IndieStudio</title><link href="https://reddit.com/r/forhire/1"/><content>Remote TypeScript role</content></entry></feed>`,
    });
    expect(redditJobs).toHaveLength(1);
    expect(redditJobs[0].company).toBe('IndieStudio');
  });

  it('builds LinkedIn past-24h Playwright URL and handles browser session states', async () => {
    const linkedinSpec = BROWSER_CONNECTOR_SPECS.find((s) => s.id === 'linkedin')!;
    let capturedUrl = '';
    const connector = new PlaywrightJobSearchConnector(linkedinSpec, async ({ searchUrl }) => {
      capturedUrl = searchUrl;
      return {
        loggedOut: false,
        items: [
          {
            title: 'Staff TypeScript Engineer',
            company: 'Notion',
            location: 'Remote',
            url: 'https://www.linkedin.com/jobs/view/987654/',
            snippet: 'TypeScript, React, Electron',
          },
        ],
      };
    });

    const jobs = await connector.fetchNew(null, { keywords: 'TypeScript', location: 'Remote' });
    expect(capturedUrl).toContain('f_TPR=r86400');
    expect(jobs).toHaveLength(1);
    expect(jobs[0].applyMethod).toBe('easy_apply');

    const loggedOutConn = new PlaywrightJobSearchConnector(linkedinSpec, async () => ({
      loggedOut: true,
      items: [],
    }));
    let note = '';
    const empty = await loggedOutConn.fetchNew(null, {
      keywords: 'TypeScript',
      onStatusNote: (n) => {
        note = n;
      },
    });
    expect(empty).toHaveLength(0);
    expect(note).toContain('persistent Playwright profile');
  });
});
