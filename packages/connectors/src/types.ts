import type {
  ApplyMethod,
  AtsProviderType,
  ConnectorFrequencyTier,
  ConnectorKind,
  RemoteWorkType,
} from '@autoapply/shared';

export interface CompanyBoardTarget {
  companyName: string;
  atsType: AtsProviderType;
  slug: string;
  careersUrl?: string;
  etag?: string | null;
  lastModified?: string | null;
}

export interface CareerPageWatchTarget {
  id: number;
  label: string;
  url: string;
  lastSnapshotJson?: string;
}

export interface AlertIngestPayload {
  channel: 'email' | 'telegram' | 'reddit';
  rawText: string;
  sourceLabel?: string;
}

export interface ConnectorQuery {
  keywords: string;
  targetRoles?: string[];
  location?: string;
  remoteOnly?: boolean;
  companyTargets?: CompanyBoardTarget[];
  watcherTargets?: CareerPageWatchTarget[];
  alertInputs?: AlertIngestPayload[];
  playwrightProfileDir?: string;
  credentials?: {
    adzunaAppId?: string | null;
    adzunaAppKey?: string | null;
    joobleApiKey?: string | null;
  };
  etag?: string | null;
  lastModified?: string | null;
  fetchFn?: typeof fetch;
  onHttpCacheUpdate?: (info: {
    targetKey: string;
    etag: string | null;
    lastModified: string | null;
    notModified: boolean;
  }) => void;
  onWatcherSnapshot?: (info: {
    id: number;
    snapshotHash: string;
    snapshotJson: string;
    disappearedUrls: string[];
  }) => void;
  onStatusNote?: (note: string) => void;
}

export interface RawJob {
  externalId?: string;
  title: string;
  company: string;
  location?: string;
  remoteFlag?: boolean;
  remoteType?: RemoteWorkType;
  description: string;
  requirements?: string[];
  salary?: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string;
  postedAt?: string;
  source: string;
  url: string;
  applyUrl?: string;
  applyMethod?: ApplyMethod;
  applyEmail?: string;
  raw?: Record<string, unknown>;
}

export interface Connector {
  readonly id: string;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly tier: ConnectorFrequencyTier;
  readonly requiresAuthOrKey: boolean;
  fetchNew(since: Date | null, query: ConnectorQuery): Promise<RawJob[]>;
}
