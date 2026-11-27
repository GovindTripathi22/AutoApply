import type { ConnectorFrequencyTier } from '@autoapply/shared';
import type { StructuredLogger } from '../logger';
import type { SettingsStore } from '../settings';
import type { DiscoveryService } from './discoveryService';

export class DiscoveryScheduler {
  private readonly discoveryService: DiscoveryService;
  private readonly settingsStore: SettingsStore;
  private readonly logger?: StructuredLogger;
  private timers: Partial<Record<ConnectorFrequencyTier, NodeJS.Timeout>> = {};
  private inFlightTiers = new Set<ConnectorFrequencyTier>();
  private running = false;

  constructor(options: {
    discoveryService: DiscoveryService;
    settingsStore: SettingsStore;
    logger?: StructuredLogger;
  }) {
    this.discoveryService = options.discoveryService;
    this.settingsStore = options.settingsStore;
    this.logger = options.logger;
  }

  async runTierNow(tier: ConnectorFrequencyTier): Promise<boolean> {
    if (this.inFlightTiers.has(tier)) {
      this.logger?.debug('scheduler', `Skipping overlapping ${tier} discovery sync (already in flight)`);
      return false;
    }
    this.inFlightTiers.add(tier);
    try {
      await this.discoveryService.syncNow({ tier });
      return true;
    } finally {
      this.inFlightTiers.delete(tier);
    }
  }

  private scheduleTier(tier: ConnectorFrequencyTier): void {
    if (!this.running) return;
    const settings = this.settingsStore.getSettings();
    if (!settings.schedulerEnabled) return;

    const baseMinutes =
      tier === 'fast'
        ? settings.fastPollMinutes
        : tier === 'aggregator'
          ? settings.aggregatorPollMinutes
          : settings.browserPollMinutes;

    // Add +/- 15% jitter so browser & aggregator polls look human and avoid thundering herds
    const jitterFactor = 0.85 + Math.random() * 0.3;
    const delayMs = Math.max(60_000, Math.round(baseMinutes * 60_000 * jitterFactor));

    this.timers[tier] = setTimeout(async () => {
      try {
        await this.runTierNow(tier);
      } catch (err) {
        this.logger?.warn('scheduler', `Tier ${tier} poll error`, {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (this.running) {
          this.scheduleTier(tier);
        }
      }
    }, delayMs);
    this.timers[tier]?.unref?.();
  }

  start(): void {
    if (this.running) return;
    const settings = this.settingsStore.getSettings();
    if (!settings.schedulerEnabled) return;
    this.running = true;
    this.scheduleTier('fast');
    this.scheduleTier('aggregator');
    this.scheduleTier('browser');
    this.logger?.info('scheduler', 'Started tiered discovery polling scheduler', {
      fastMin: settings.fastPollMinutes,
      aggregatorMin: settings.aggregatorPollMinutes,
      browserMin: settings.browserPollMinutes,
    });
  }

  stop(): void {
    this.running = false;
    for (const key of Object.keys(this.timers) as ConnectorFrequencyTier[]) {
      const t = this.timers[key];
      if (t) clearTimeout(t);
      delete this.timers[key];
    }
  }

  restart(): void {
    this.stop();
    this.start();
  }
}
