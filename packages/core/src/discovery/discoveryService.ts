import { desc, eq } from 'drizzle-orm';
import {
  autoDiscoverAtsBoards,
  CareerPageWatcherConnector,
  conditionalFetch,
  createConnectorRegistry,
  DEFAULT_OPEN_ATS_BOARDS,
  isFuzzyDuplicateJob,
  normalizeRawJob,
  parseJobAlertContent,
  type BrowserScrapeFn,
  type Connector,
  type DiscoveredAtsBoard,
  type RawJob,
} from '@autoapply/connectors';
import type {
  ApplyMethod,
  AtsProviderType,
  CareerWatcherTarget,
  CompanyWatchTarget,
  ConnectorFrequencyTier,
  ConnectorStatusRecord,
  DiscoverySyncSummary,
  JobStatus,
  NormalizedJobRecord,
  RemoteWorkType,
} from '@autoapply/shared';
import type { AutoApplyDb } from '../db/client';
import {
  careerWatchersTable,
  companyWatchlistsTable,
  connectorStatesTable,
  jobsTable,
} from '../db/schema';
import type { StructuredLogger } from '../logger';
import type { MatchingEngineService } from '../matching/matchingService';
import type { AuditAndRateLimiter } from '../rateLimiter';
import type { SettingsStore } from '../settings';
import type { ProfileVaultService } from '../vault/profileService';
import { evaluateHardFilters } from './hardFilter';

const CLOSED_PHRASES = [
  'no longer accepting applications',
  'this job is no longer available',
  'job has been closed',
  'position has been filled',
  'sorry, we couldn’t find',
  "sorry, we couldn't find",
  'the job you are looking for does not exist',
];

export class DiscoveryService {
  private readonly db: AutoApplyDb;
  private readonly settingsStore: SettingsStore;
  private readonly profileVault: ProfileVaultService;
  private readonly rateLimiter: AuditAndRateLimiter;
  private readonly matchingEngine: MatchingEngineService;
  private readonly logger?: StructuredLogger;
  private readonly registry: Map<string, Connector>;
  private readonly fetchFn: typeof fetch;

  constructor(options: {
    db: AutoApplyDb;
    settingsStore: SettingsStore;
    profileVault: ProfileVaultService;
    rateLimiter: AuditAndRateLimiter;
    matchingEngine: MatchingEngineService;
    logger?: StructuredLogger;
    browserScrapeFn?: BrowserScrapeFn;
    fetchFn?: typeof fetch;
  }) {
    this.db = options.db;
    this.settingsStore = options.settingsStore;
    this.profileVault = options.profileVault;
    this.rateLimiter = options.rateLimiter;
    this.matchingEngine = options.matchingEngine;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? fetch;
    this.registry = createConnectorRegistry({
      browserScrapeFn: options.browserScrapeFn,
    });
    this.ensureDefaultConnectorStates();
  }

  private ensureDefaultConnectorStates(): void {
    const existing = new Set(
      this.db.select({ id: connectorStatesTable.id }).from(connectorStatesTable).all().map((r) => r.id)
    );

    for (const conn of this.registry.values()) {
      if (existing.has(conn.id)) continue;
      // Browser connectors default to disabled until user enables & signs into persistent profile
      const defaultEnabled = conn.kind === 'browser' ? 0 : 1;
      this.db
        .insert(connectorStatesTable)
        .values({
          id: conn.id,
          enabled: defaultEnabled,
          lastStatus: 'idle',
          lastMessage:
            conn.kind === 'browser'
              ? 'Sign in with Playwright persistent profile, then enable'
              : 'Ready',
          jobsFoundLastRun: 0,
        })
        .run();
    }
  }

  private tierIntervalMinutes(tier: ConnectorFrequencyTier): number {
    const settings = this.settingsStore.getSettings();
    if (tier === 'fast') return settings.fastPollMinutes;
    if (tier === 'aggregator') return settings.aggregatorPollMinutes;
    return settings.browserPollMinutes;
  }

  listConnectors(): ConnectorStatusRecord[] {
    const rows = this.db.select().from(connectorStatesTable).all();
    const rowMap = new Map(rows.map((r) => [r.id, r]));
    const out: ConnectorStatusRecord[] = [];

    for (const conn of this.registry.values()) {
      const state = rowMap.get(conn.id);
      out.push({
        id: conn.id,
        name: conn.name,
        kind: conn.kind,
        tier: conn.tier,
        enabled: state ? Boolean(state.enabled) : conn.kind !== 'browser',
        requiresAuthOrKey: conn.requiresAuthOrKey,
        intervalMinutes: this.tierIntervalMinutes(conn.tier),
        lastRunAt: state?.lastRunAt ?? null,
        nextRunAt: state?.nextRunAt ?? null,
        lastStatus: (state?.lastStatus as ConnectorStatusRecord['lastStatus']) ?? 'idle',
        lastMessage: state?.lastMessage ?? 'Ready',
        jobsFoundLastRun: state?.jobsFoundLastRun ?? 0,
      });
    }
    return out;
  }

  toggleConnector(id: string, enabled: boolean): ConnectorStatusRecord {
    if (!this.registry.has(id)) {
      throw new Error(`Unknown connector: ${id}`);
    }
    this.db
      .update(connectorStatesTable)
      .set({ enabled: enabled ? 1 : 0 })
      .where(eq(connectorStatesTable.id, id))
      .run();
    const updated = this.listConnectors().find((c) => c.id === id);
    if (!updated) throw new Error(`Connector ${id} state missing`);
    return updated;
  }

  // Company ATS Watchlists

  listCompanies(): CompanyWatchTarget[] {
    return this.db
      .select()
      .from(companyWatchlistsTable)
      .orderBy(desc(companyWatchlistsTable.id))
      .all()
      .map((r) => ({
        id: r.id,
        companyName: r.companyName,
        atsType: r.atsType as AtsProviderType,
        slug: r.slug,
        careersUrl: r.careersUrl,
        enabled: Boolean(r.enabled),
        etag: r.etag,
        lastModified: r.lastModified,
        lastSyncedAt: r.lastSyncedAt,
        jobsFound: r.jobsFound,
        createdAt: r.createdAt,
      }));
  }

  upsertCompany(input: {
    companyName: string;
    atsType: AtsProviderType;
    slug: string;
    careersUrl?: string;
    enabled?: boolean;
  }): CompanyWatchTarget {
    const now = new Date().toISOString();
    const normalizedSlug = input.slug.trim().toLowerCase();
    const existing = this.db
      .select()
      .from(companyWatchlistsTable)
      .all()
      .find((r) => r.atsType === input.atsType && r.slug === normalizedSlug);

    if (existing) {
      const updated = this.db
        .update(companyWatchlistsTable)
        .set({
          companyName: input.companyName.trim(),
          careersUrl: input.careersUrl ?? existing.careersUrl,
          enabled: input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0,
        })
        .where(eq(companyWatchlistsTable.id, existing.id))
        .returning()
        .get();
      return {
        id: updated.id,
        companyName: updated.companyName,
        atsType: updated.atsType as AtsProviderType,
        slug: updated.slug,
        careersUrl: updated.careersUrl,
        enabled: Boolean(updated.enabled),
        etag: updated.etag,
        lastModified: updated.lastModified,
        lastSyncedAt: updated.lastSyncedAt,
        jobsFound: updated.jobsFound,
        createdAt: updated.createdAt,
      };
    }

    const inserted = this.db
      .insert(companyWatchlistsTable)
      .values({
        companyName: input.companyName.trim(),
        atsType: input.atsType,
        slug: normalizedSlug,
        careersUrl: input.careersUrl ?? '',
        enabled: input.enabled === false ? 0 : 1,
        jobsFound: 0,
        createdAt: now,
      })
      .returning()
      .get();

    return {
      id: inserted.id,
      companyName: inserted.companyName,
      atsType: inserted.atsType as AtsProviderType,
      slug: inserted.slug,
      careersUrl: inserted.careersUrl,
      enabled: Boolean(inserted.enabled),
      etag: inserted.etag,
      lastModified: inserted.lastModified,
      lastSyncedAt: inserted.lastSyncedAt,
      jobsFound: inserted.jobsFound,
      createdAt: inserted.createdAt,
    };
  }

  toggleCompany(id: number, enabled: boolean): CompanyWatchTarget {
    const row = this.db
      .update(companyWatchlistsTable)
      .set({ enabled: enabled ? 1 : 0 })
      .where(eq(companyWatchlistsTable.id, id))
      .returning()
      .get();
    if (!row) throw new Error(`Company target #${id} not found`);
    return {
      id: row.id,
      companyName: row.companyName,
      atsType: row.atsType as AtsProviderType,
      slug: row.slug,
      careersUrl: row.careersUrl,
      enabled: Boolean(row.enabled),
      etag: row.etag,
      lastModified: row.lastModified,
      lastSyncedAt: row.lastSyncedAt,
      jobsFound: row.jobsFound,
      createdAt: row.createdAt,
    };
  }

  deleteCompany(id: number): void {
    this.db.delete(companyWatchlistsTable).where(eq(companyWatchlistsTable.id, id)).run();
  }

  async autoDiscoverCompanies(queryOrUrl: string): Promise<DiscoveredAtsBoard[]> {
    return autoDiscoverAtsBoards(queryOrUrl, this.fetchFn);
  }

  seedOpenBoards(): CompanyWatchTarget[] {
    for (const board of DEFAULT_OPEN_ATS_BOARDS) {
      this.upsertCompany({
        companyName: board.companyName,
        atsType: board.atsType,
        slug: board.slug,
        careersUrl: board.careersUrl ?? '',
        enabled: true,
      });
    }
    return this.listCompanies();
  }

  // Career Page Watchers

  listWatchers(): CareerWatcherTarget[] {
    return this.db
      .select()
      .from(careerWatchersTable)
      .orderBy(desc(careerWatchersTable.id))
      .all()
      .map((r) => ({
        id: r.id,
        label: r.label,
        url: r.url,
        enabled: Boolean(r.enabled),
        lastSnapshotHash: r.lastSnapshotHash,
        lastSyncedAt: r.lastSyncedAt,
        jobsFound: r.jobsFound,
        createdAt: r.createdAt,
      }));
  }

  createWatcher(input: { label: string; url: string; enabled?: boolean }): CareerWatcherTarget {
    const now = new Date().toISOString();
    const existing = this.db
      .select()
      .from(careerWatchersTable)
      .where(eq(careerWatchersTable.url, input.url.trim()))
      .get();

    if (existing) {
      return {
        id: existing.id,
        label: existing.label,
        url: existing.url,
        enabled: Boolean(existing.enabled),
        lastSnapshotHash: existing.lastSnapshotHash,
        lastSyncedAt: existing.lastSyncedAt,
        jobsFound: existing.jobsFound,
        createdAt: existing.createdAt,
      };
    }

    const row = this.db
      .insert(careerWatchersTable)
      .values({
        label: input.label.trim(),
        url: input.url.trim(),
        enabled: input.enabled === false ? 0 : 1,
        lastSnapshotHash: '',
        lastSnapshotJson: '{}',
        jobsFound: 0,
        createdAt: now,
      })
      .returning()
      .get();

    return {
      id: row.id,
      label: row.label,
      url: row.url,
      enabled: Boolean(row.enabled),
      lastSnapshotHash: row.lastSnapshotHash,
      lastSyncedAt: row.lastSyncedAt,
      jobsFound: row.jobsFound,
      createdAt: row.createdAt,
    };
  }

  deleteWatcher(id: number): void {
    this.db.delete(careerWatchersTable).where(eq(careerWatchersTable.id, id)).run();
  }

  async runWatcherNow(id: number): Promise<DiscoverySyncSummary> {
    const row = this.db
      .select()
      .from(careerWatchersTable)
      .where(eq(careerWatchersTable.id, id))
      .get();
    if (!row) throw new Error(`Career watcher #${id} not found`);

    const watcher = new CareerPageWatcherConnector();
    const summary: DiscoverySyncSummary = {
      connectorsRun: [watcher.id],
      fetchedCount: 0,
      insertedCount: 0,
      dedupedCount: 0,
      hardFilteredCount: 0,
      closedMarkedCount: 0,
      scoredCount: 0,
      errors: [],
    };

    try {
      const rawJobs = await watcher.fetchTarget(
        {
          id: row.id,
          label: row.label,
          url: row.url,
          lastSnapshotJson: row.lastSnapshotJson,
        },
        {
          keywords: '',
          fetchFn: this.fetchFn,
          onWatcherSnapshot: (snap) => {
            const now = new Date().toISOString();
            this.db
              .update(careerWatchersTable)
              .set({
                lastSnapshotHash: snap.snapshotHash,
                lastSnapshotJson: snap.snapshotJson,
                lastSyncedAt: now,
              })
              .where(eq(careerWatchersTable.id, snap.id))
              .run();

            for (const goneUrl of snap.disappearedUrls) {
              summary.closedMarkedCount += this.markUrlClosed(goneUrl);
            }
          },
        }
      );

      summary.fetchedCount = rawJobs.length;
      const ingested = await this.ingestNormalizedJobs(rawJobs);
      summary.insertedCount = ingested.insertedIds.length;
      summary.dedupedCount = ingested.dedupedCount;
      summary.hardFilteredCount = ingested.hardFilteredCount;
      summary.scoredCount = ingested.scoredCount;

      this.db
        .update(careerWatchersTable)
        .set({ jobsFound: row.jobsFound + ingested.insertedIds.length })
        .where(eq(careerWatchersTable.id, row.id))
        .run();
    } catch (err) {
      summary.errors.push({
        source: `watcher:${row.label}`,
        message: err instanceof Error ? err.message : String(err),
      });
    }

    return summary;
  }

  private markUrlClosed(url: string): number {
    const all = this.db.select().from(jobsTable).all();
    let count = 0;
    for (const j of all) {
      if (
        j.status !== 'closed' &&
        (j.canonicalUrl === url || j.applyUrl === url || j.url === url)
      ) {
        this.db
          .update(jobsTable)
          .set({ status: 'closed', lastCheckedAt: new Date().toISOString() })
          .where(eq(jobsTable.id, j.id))
          .run();
        count++;
      }
    }
    return count;
  }

  async ingestNormalizedJobs(rawJobs: RawJob[]): Promise<{
    insertedIds: number[];
    dedupedCount: number;
    hardFilteredCount: number;
    scoredCount: number;
  }> {
    if (rawJobs.length === 0) {
      return { insertedIds: [], dedupedCount: 0, hardFilteredCount: 0, scoredCount: 0 };
    }

    const profile = this.profileVault.getProfile();
    const skills = this.profileVault.listSkills();
    const existingRows = this.db.select().from(jobsTable).all();
    const existingHashes = new Set(existingRows.map((r) => r.jobHash).filter(Boolean));
    const existingCandidates = existingRows.map((r) => ({
      hash: r.jobHash,
      title: r.title,
      company: r.company,
      location: r.location ?? '',
      canonicalUrl: r.canonicalUrl || r.url,
    }));

    const insertedIds: number[] = [];
    let dedupedCount = 0;
    let hardFilteredCount = 0;

    for (const raw of rawJobs) {
      const normalized = normalizeRawJob(raw);

      if (existingHashes.has(normalized.jobHash)) {
        dedupedCount++;
        continue;
      }

      const fuzzyMatch = existingCandidates.find((ex) =>
        isFuzzyDuplicateJob(
          {
            title: normalized.title,
            company: normalized.company,
            location: normalized.location,
            canonicalUrl: normalized.canonicalUrl,
          },
          ex
        )
      );
      if (fuzzyMatch) {
        dedupedCount++;
        continue;
      }

      const hardFilter = evaluateHardFilters({
        job: normalized,
        profile,
        skills,
      });
      if (!hardFilter.passed) {
        hardFilteredCount++;
      }

      const inserted = this.db
        .insert(jobsTable)
        .values({
          externalId: normalized.externalId,
          source: normalized.source,
          title: normalized.title,
          company: normalized.company,
          location: normalized.location,
          remoteType: normalized.remoteType,
          url: normalized.canonicalUrl,
          description: normalized.description,
          matchScore: null,
          status: hardFilter.passed ? 'discovered' : 'skipped',
          discoveredAt: normalized.discoveredAt,
          jobHash: normalized.jobHash,
          canonicalUrl: normalized.canonicalUrl,
          remoteFlag: normalized.remoteFlag ? 1 : 0,
          requirementsJson: JSON.stringify(normalized.requirements),
          salary: normalized.salary,
          salaryMin: normalized.salaryMin,
          salaryMax: normalized.salaryMax,
          salaryCurrency: normalized.salaryCurrency,
          postedAt: normalized.postedAt,
          applyUrl: normalized.applyUrl,
          applyMethod: normalized.applyMethod,
          applyEmail: normalized.applyEmail,
          isNew: 1,
          hardFilterPassed: hardFilter.passed ? 1 : 0,
          hardFilterReasonsJson: JSON.stringify(hardFilter.reasons),
          duplicateOfHash: null,
          lastCheckedAt: normalized.discoveredAt,
          rawJson: normalized.rawJson,
        })
        .returning()
        .get();

      existingHashes.add(normalized.jobHash);
      existingCandidates.push({
        hash: normalized.jobHash,
        title: normalized.title,
        company: normalized.company,
        location: normalized.location,
        canonicalUrl: normalized.canonicalUrl,
      });
      insertedIds.push(inserted.id);
    }

    let scoredCount = 0;
    for (const id of insertedIds) {
      try {
        await this.matchingEngine.scoreJob(id, { useLlm: false });
        scoredCount++;
      } catch (err) {
        this.logger?.warn('matching', `Auto-score failed for job #${id}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return { insertedIds, dedupedCount, hardFilteredCount, scoredCount };
  }

  async createManualJob(input: {
    title: string;
    company: string;
    location?: string;
    remoteFlag?: boolean;
    description: string;
    salary?: string;
    applyUrl: string;
    applyMethod?: ApplyMethod;
    applyEmail?: string;
    source?: string;
  }): Promise<NormalizedJobRecord> {
    const raw: RawJob = {
      title: input.title,
      company: input.company,
      location: input.location ?? 'Remote',
      remoteFlag: input.remoteFlag ?? true,
      description: input.description,
      salary: input.salary ?? '',
      url: input.applyUrl,
      applyUrl: input.applyUrl,
      applyMethod: input.applyMethod ?? 'external_form',
      applyEmail: input.applyEmail ?? '',
      source: input.source ?? 'manual',
    };
    const res = await this.ingestNormalizedJobs([raw]);
    if (res.insertedIds.length === 0) {
      const normalized = normalizeRawJob(raw);
      const existing = this.listJobs({ includeClosed: true, limit: 300 }).find(
        (j) => j.jobHash === normalized.jobHash || j.canonicalUrl === normalized.canonicalUrl
      );
      if (existing) return existing;
      throw new Error('Job matched an existing duplicate record');
    }
    const created = this.getJobById(res.insertedIds[0]);
    if (!created) throw new Error('Failed to load newly created job');
    return created;
  }

  async ingestAlert(input: {
    channel: 'email' | 'telegram' | 'reddit';
    rawText: string;
    sourceLabel?: string;
  }): Promise<DiscoverySyncSummary> {
    const rawJobs = parseJobAlertContent(input);
    const ingested = await this.ingestNormalizedJobs(rawJobs);

    this.rateLimiter.recordAudit({
      actionType: 'discovery_sync',
      target: `alert:${input.channel}`,
      status: 'succeeded',
      details: {
        fetched: rawJobs.length,
        inserted: ingested.insertedIds.length,
        deduped: ingested.dedupedCount,
      },
    });

    return {
      connectorsRun: [`alert_${input.channel}`],
      fetchedCount: rawJobs.length,
      insertedCount: ingested.insertedIds.length,
      dedupedCount: ingested.dedupedCount,
      hardFilteredCount: ingested.hardFilteredCount,
      closedMarkedCount: 0,
      scoredCount: ingested.scoredCount,
      errors: [],
    };
  }

  async syncNow(options?: {
    connectorId?: string;
    tier?: ConnectorFrequencyTier;
    keywords?: string;
  }): Promise<DiscoverySyncSummary> {
    const settings = this.settingsStore.getSettings();
    const profile = this.profileVault.getProfile();
    const keywords =
      options?.keywords?.trim() ||
      settings.discoveryKeywords.trim() ||
      profile.preferences.targetRoles[0] ||
      'software engineer';

    const connectorStates = this.db.select().from(connectorStatesTable).all();
    const stateMap = new Map(connectorStates.map((s) => [s.id, s]));

    const connectorsToRun = Array.from(this.registry.values()).filter((conn) => {
      if (options?.connectorId) return conn.id === options.connectorId;
      const st = stateMap.get(conn.id);
      const isEnabled = st ? Boolean(st.enabled) : conn.kind !== 'browser';
      if (!isEnabled) return false;
      if (options?.tier) return conn.tier === options.tier;
      return conn.id !== 'alert_ingest';
    });

    const companyTargets = this.listCompanies().filter((c) => c.enabled);
    const watcherTargets = this.db
      .select()
      .from(careerWatchersTable)
      .all()
      .filter((w) => w.enabled);

    const summary: DiscoverySyncSummary = {
      connectorsRun: [],
      fetchedCount: 0,
      insertedCount: 0,
      dedupedCount: 0,
      hardFilteredCount: 0,
      closedMarkedCount: 0,
      scoredCount: 0,
      errors: [],
    };

    for (const conn of connectorsToRun) {
      const state = stateMap.get(conn.id);
      const since = state?.lastRunAt ? new Date(state.lastRunAt) : null;
      summary.connectorsRun.push(conn.id);
      let statusNote = '';

      try {
        const rawJobs = await this.rateLimiter.guardExternalAction(
          {
            actionType: 'discovery_sync',
            target: conn.id,
            limits: {
              maxPerMinute: Math.max(20, settings.maxExternalActionsPerMinute * 6),
              maxPerDay: Math.max(400, settings.maxExternalActionsPerDay * 20),
            },
          },
          () =>
            conn.fetchNew(since, {
              keywords,
              targetRoles: profile.preferences.targetRoles,
              location: profile.preferences.preferredLocations[0] ?? profile.location,
              remoteOnly: profile.preferences.remotePreference === 'remote',
              companyTargets: companyTargets.map((c) => ({
                companyName: c.companyName,
                atsType: c.atsType,
                slug: c.slug,
                careersUrl: c.careersUrl,
                etag: c.etag,
                lastModified: c.lastModified,
              })),
              watcherTargets: watcherTargets.map((w) => ({
                id: w.id,
                label: w.label,
                url: w.url,
                lastSnapshotJson: w.lastSnapshotJson,
              })),
              playwrightProfileDir: settings.playwrightProfileDir,
              credentials: {
                adzunaAppId: this.settingsStore.getSecret('adzuna_app_id'),
                adzunaAppKey: this.settingsStore.getSecret('adzuna_app_key'),
                joobleApiKey: this.settingsStore.getSecret('jooble_api_key'),
              },
              etag: state?.etag,
              lastModified: state?.lastModified,
              fetchFn: this.fetchFn,
              onHttpCacheUpdate: (info) => {
                if (info.targetKey === conn.id) {
                  this.db
                    .update(connectorStatesTable)
                    .set({ etag: info.etag, lastModified: info.lastModified })
                    .where(eq(connectorStatesTable.id, conn.id))
                    .run();
                } else if (info.targetKey.includes(':')) {
                  const [atsType, slug] = info.targetKey.split(':');
                  const target = companyTargets.find(
                    (c) => c.atsType === atsType && c.slug === slug
                  );
                  if (target) {
                    this.db
                      .update(companyWatchlistsTable)
                      .set({
                        etag: info.etag,
                        lastModified: info.lastModified,
                        lastSyncedAt: new Date().toISOString(),
                      })
                      .where(eq(companyWatchlistsTable.id, target.id))
                      .run();
                  }
                }
              },
              onWatcherSnapshot: (snap) => {
                this.db
                  .update(careerWatchersTable)
                  .set({
                    lastSnapshotHash: snap.snapshotHash,
                    lastSnapshotJson: snap.snapshotJson,
                    lastSyncedAt: new Date().toISOString(),
                  })
                  .where(eq(careerWatchersTable.id, snap.id))
                  .run();

                for (const goneUrl of snap.disappearedUrls) {
                  summary.closedMarkedCount += this.markUrlClosed(goneUrl);
                }
              },
              onStatusNote: (note) => {
                statusNote = note;
              },
            })
        );

        const ingested = await this.ingestNormalizedJobs(rawJobs);
        summary.fetchedCount += rawJobs.length;
        summary.insertedCount += ingested.insertedIds.length;
        summary.dedupedCount += ingested.dedupedCount;
        summary.hardFilteredCount += ingested.hardFilteredCount;
        summary.scoredCount += ingested.scoredCount;

        const now = new Date();
        const nextRunAt = new Date(
          now.getTime() + this.tierIntervalMinutes(conn.tier) * 60_000
        ).toISOString();

        this.db
          .update(connectorStatesTable)
          .set({
            lastRunAt: now.toISOString(),
            nextRunAt,
            lastStatus: statusNote ? 'skipped' : 'ok',
            lastMessage:
              statusNote || `Fetched ${rawJobs.length}, added ${ingested.insertedIds.length}`,
            jobsFoundLastRun: rawJobs.length,
          })
          .where(eq(connectorStatesTable.id, conn.id))
          .run();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        summary.errors.push({ source: conn.id, message });
        this.db
          .update(connectorStatesTable)
          .set({
            lastRunAt: new Date().toISOString(),
            lastStatus: 'error',
            lastMessage: message.slice(0, 220),
          })
          .where(eq(connectorStatesTable.id, conn.id))
          .run();
        this.logger?.warn('discovery', `Connector ${conn.id} failed`, { error: message });
      }
    }

    this.logger?.info('discovery', 'Completed discovery sync', summary as unknown as Record<string, unknown>);
    return summary;
  }

  async checkJobFreshness(
    jobId: number,
    fetchFn: typeof fetch = this.fetchFn
  ): Promise<{
    jobId: number;
    status: JobStatus;
    httpStatus: number | null;
    closed: boolean;
    message: string;
  }> {
    const job = this.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get();
    if (!job) throw new Error(`Job #${jobId} not found`);

    const targetUrl = job.applyUrl || job.canonicalUrl || job.url;
    const now = new Date().toISOString();
    if (!targetUrl.startsWith('http')) {
      this.db
        .update(jobsTable)
        .set({ lastCheckedAt: now })
        .where(eq(jobsTable.id, jobId))
        .run();
      return {
        jobId,
        status: job.status as JobStatus,
        httpStatus: null,
        closed: job.status === 'closed',
        message: 'Non-HTTP application target (email/manual); kept current status.',
      };
    }

    try {
      const res = await conditionalFetch(targetUrl, {
        method: 'GET',
        timeoutMs: 9000,
        fetchFn,
      });

      const bodyLower = res.bodyText.toLowerCase();
      const closedPhraseFound = CLOSED_PHRASES.some((phrase) => bodyLower.includes(phrase));
      const isClosed = res.status === 404 || res.status === 410 || closedPhraseFound;

      const nextStatus: JobStatus = isClosed ? 'closed' : (job.status as JobStatus);
      this.db
        .update(jobsTable)
        .set({
          status: nextStatus,
          lastCheckedAt: now,
        })
        .where(eq(jobsTable.id, jobId))
        .run();

      this.rateLimiter.recordAudit({
        actionType: 'freshness_check',
        target: targetUrl,
        status: 'succeeded',
        details: { httpStatus: res.status, closed: isClosed },
      });

      return {
        jobId,
        status: nextStatus,
        httpStatus: res.status,
        closed: isClosed,
        message: isClosed
          ? `Posting is closed (HTTP ${res.status}${closedPhraseFound ? ' / closed banner detected' : ''}).`
          : `Posting still active (HTTP ${res.status}).`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.db
        .update(jobsTable)
        .set({ lastCheckedAt: now })
        .where(eq(jobsTable.id, jobId))
        .run();
      return {
        jobId,
        status: job.status as JobStatus,
        httpStatus: null,
        closed: job.status === 'closed',
        message: `Freshness check inconclusive: ${msg}`,
      };
    }
  }

  /**
   * Safety guard called before any automated apply flow (Phase 5).
   */
  async assertJobStillOpen(jobId: number): Promise<void> {
    const check = await this.checkJobFreshness(jobId);
    if (check.closed || check.status === 'closed') {
      throw new Error(`Refusing to apply to closed job #${jobId}: ${check.message}`);
    }
  }

  markJobsSeen(params: { ids?: number[]; markAll?: boolean }): void {
    if (params.markAll) {
      this.db.update(jobsTable).set({ isNew: 0 }).run();
      return;
    }
    for (const id of params.ids ?? []) {
      this.db.update(jobsTable).set({ isNew: 0 }).where(eq(jobsTable.id, id)).run();
    }
  }

  setJobStatus(jobId: number, status: JobStatus): NormalizedJobRecord {
    const updated = this.db
      .update(jobsTable)
      .set({ status, isNew: 0 })
      .where(eq(jobsTable.id, jobId))
      .returning()
      .get();
    if (!updated) throw new Error(`Job #${jobId} not found`);
    const record = this.getJobById(jobId);
    if (!record) throw new Error(`Job #${jobId} not found`);
    return record;
  }

  private hydrateJobRow(
    row: typeof jobsTable.$inferSelect,
    matchMap: ReturnType<MatchingEngineService['getCachedMatchMap']>
  ): NormalizedJobRecord {
    return {
      id: row.id,
      jobHash: row.jobHash || String(row.id),
      canonicalUrl: row.canonicalUrl || row.url,
      title: row.title,
      company: row.company,
      location: row.location ?? 'Unspecified',
      remoteFlag: Boolean(row.remoteFlag),
      remoteType: (row.remoteType as RemoteWorkType) || 'unknown',
      description: row.description,
      requirements: JSON.parse(row.requirementsJson || '[]') as string[],
      salary: row.salary ?? '',
      salaryMin: row.salaryMin ?? null,
      salaryMax: row.salaryMax ?? null,
      salaryCurrency: row.salaryCurrency ?? 'USD',
      postedAt: row.postedAt || row.discoveredAt,
      source: row.source,
      applyUrl: row.applyUrl || row.url,
      applyMethod: (row.applyMethod as ApplyMethod) || 'unknown',
      applyEmail: row.applyEmail ?? '',
      discoveredAt: row.discoveredAt,
      isNew: Boolean(row.isNew),
      status: row.status as JobStatus,
      hardFilterPassed: Boolean(row.hardFilterPassed),
      hardFilterReasons: JSON.parse(row.hardFilterReasonsJson || '[]') as string[],
      duplicateOfHash: row.duplicateOfHash ?? null,
      lastCheckedAt: row.lastCheckedAt ?? null,
      matchScore: row.matchScore ?? null,
      matchResult: matchMap.get(row.id) ?? null,
    };
  }

  getJobById(jobId: number): NormalizedJobRecord | null {
    const row = this.db.select().from(jobsTable).where(eq(jobsTable.id, jobId)).get();
    if (!row) return null;
    const matchMap = this.matchingEngine.getCachedMatchMap();
    return this.hydrateJobRow(row, matchMap);
  }

  listJobs(query?: {
    search?: string;
    source?: string;
    status?: string;
    remoteType?: string;
    newOnly?: boolean;
    minScore?: number;
    includeClosed?: boolean;
    limit?: number;
  }): NormalizedJobRecord[] {
    const matchMap = this.matchingEngine.getCachedMatchMap();
    let rows = this.db
      .select()
      .from(jobsTable)
      .orderBy(desc(jobsTable.id))
      .all()
      .map((r) => this.hydrateJobRow(r, matchMap));

    if (!query?.includeClosed && query?.status !== 'closed') {
      rows = rows.filter((j) => j.status !== 'closed');
    }
    if (query?.status && query.status !== 'all') {
      rows = rows.filter((j) => j.status === query.status);
    }
    if (query?.source && query.source !== 'all') {
      rows = rows.filter((j) => j.source === query.source);
    }
    if (query?.remoteType && query.remoteType !== 'all') {
      rows = rows.filter((j) => j.remoteType === query.remoteType);
    }
    if (query?.newOnly) {
      rows = rows.filter((j) => j.isNew);
    }
    if (typeof query?.minScore === 'number' && query.minScore > 0) {
      rows = rows.filter((j) => (j.matchScore ?? 0) >= query.minScore!);
    }
    if (query?.search?.trim()) {
      const q = query.search.trim().toLowerCase();
      rows = rows.filter(
        (j) =>
          j.title.toLowerCase().includes(q) ||
          j.company.toLowerCase().includes(q) ||
          j.location.toLowerCase().includes(q) ||
          j.description.toLowerCase().includes(q)
      );
    }

    return rows.slice(0, query?.limit ?? 150);
  }
}
