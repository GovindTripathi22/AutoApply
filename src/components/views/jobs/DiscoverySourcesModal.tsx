import { useEffect, useState } from 'react';
import {
  Building2,
  Globe,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AtsProviderType,
  CareerWatcherTarget,
  CompanyWatchTarget,
  ConnectorStatusRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

export type DiscoveryModalTab = 'connectors' | 'companies' | 'watchers' | 'alerts';

interface DiscoverySourcesModalProps {
  open: boolean;
  initialTab?: DiscoveryModalTab;
  connectors: ConnectorStatusRecord[];
  companies: CompanyWatchTarget[];
  watchers: CareerWatcherTarget[];
  onClose: () => void;
  onRefreshAll: () => Promise<void>;
  onNotice: (msg: string) => void;
}

export function DiscoverySourcesModal({
  open,
  initialTab = 'connectors',
  connectors,
  companies,
  watchers,
  onClose,
  onRefreshAll,
  onNotice,
}: DiscoverySourcesModalProps) {
  const [tab, setTab] = useState<DiscoveryModalTab>(initialTab);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  // Company ATS Manager state
  const [discoverQuery, setDiscoverQuery] = useState('');
  const [discoveredBoards, setDiscoveredBoards] = useState<
    Array<{
      companyName: string;
      atsType: AtsProviderType;
      slug: string;
      careersUrl: string;
      verified: boolean;
      jobCount: number;
    }>
  >([]);
  const [newCompanyName, setNewCompanyName] = useState('');
  const [newCompanyAts, setNewCompanyAts] = useState<AtsProviderType>('greenhouse');
  const [newCompanySlug, setNewCompanySlug] = useState('');
  const [newCompanyUrl, setNewCompanyUrl] = useState('');

  // Career Watcher state
  const [watcherLabel, setWatcherLabel] = useState('');
  const [watcherUrl, setWatcherUrl] = useState('');

  // Alert Ingestion & Manual Job state
  const [alertChannel, setAlertChannel] = useState<'email' | 'telegram' | 'reddit'>('email');
  const [alertLabel, setAlertLabel] = useState('');
  const [alertText, setAlertText] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualCompany, setManualCompany] = useState('');
  const [manualLocation, setManualLocation] = useState('Remote');
  const [manualSalary, setManualSalary] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualDescription, setManualDescription] = useState('');

  if (!open) return null;

  const handleToggleConnector = async (id: string, enabled: boolean) => {
    setBusyId(`toggle-${id}`);
    try {
      await ipcClient.invoke('discovery:toggleConnector', { id, enabled });
      await onRefreshAll();
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncConnector = async (id: string) => {
    setBusyId(`sync-${id}`);
    try {
      const summary = await ipcClient.invoke('discovery:syncNow', { connectorId: id });
      await onRefreshAll();
      onNotice(
        `Synced ${id}: fetched ${summary.fetchedCount}, added ${summary.insertedCount}, deduped ${summary.dedupedCount}.`
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAutoDiscover = async () => {
    if (!discoverQuery.trim()) return;
    setBusyId('autodiscover');
    try {
      const res = await ipcClient.invoke('companies:autoDiscover', {
        queryOrUrl: discoverQuery.trim(),
      });
      setDiscoveredBoards(res.detected);
      if (res.detected.length === 0) {
        onNotice('No public ATS boards detected for that slug/URL. You can still add it manually.');
      }
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleAddCompany = async (payload: {
    companyName: string;
    atsType: AtsProviderType;
    slug: string;
    careersUrl?: string;
  }) => {
    setBusyId('add-company');
    try {
      await ipcClient.invoke('companies:upsert', {
        companyName: payload.companyName,
        atsType: payload.atsType,
        slug: payload.slug,
        careersUrl: payload.careersUrl ?? '',
        enabled: true,
      });
      setNewCompanyName('');
      setNewCompanySlug('');
      setNewCompanyUrl('');
      await onRefreshAll();
      onNotice(`Added ${payload.companyName} (${payload.atsType}:${payload.slug}) to ATS watchlist.`);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSeedOpenBoards = async () => {
    setBusyId('seed-boards');
    try {
      await ipcClient.invoke('companies:seedOpenBoards');
      await onRefreshAll();
      onNotice('Loaded starter open ATS boards (Vercel, Stripe, Linear, Spotify).');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateWatcher = async () => {
    if (!watcherLabel.trim() || !watcherUrl.trim()) return;
    setBusyId('add-watcher');
    try {
      await ipcClient.invoke('watchers:create', {
        label: watcherLabel.trim(),
        url: watcherUrl.trim(),
        enabled: true,
      });
      setWatcherLabel('');
      setWatcherUrl('');
      await onRefreshAll();
      onNotice('Career page watcher saved.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunWatcher = async (id: number) => {
    setBusyId(`watcher-${id}`);
    try {
      const summary = await ipcClient.invoke('watchers:runNow', { id });
      await onRefreshAll();
      onNotice(
        `Watcher diff complete: ${summary.insertedCount} new postings, ${summary.closedMarkedCount} closed.`
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleIngestAlert = async () => {
    if (alertText.trim().length < 10) return;
    setBusyId('ingest-alert');
    try {
      const summary = await ipcClient.invoke('discovery:ingestAlert', {
        channel: alertChannel,
        rawText: alertText,
        sourceLabel: alertLabel.trim() || undefined,
      });
      setAlertText('');
      await onRefreshAll();
      onNotice(
        `Ingested ${summary.fetchedCount} alert items (${summary.insertedCount} added, ${summary.dedupedCount} deduped).`
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateManualJob = async () => {
    if (!manualTitle.trim() || !manualCompany.trim() || !manualUrl.trim() || manualDescription.trim().length < 10) {
      return;
    }
    setBusyId('manual-job');
    try {
      await ipcClient.invoke('jobs:createManual', {
        title: manualTitle.trim(),
        company: manualCompany.trim(),
        location: manualLocation.trim() || 'Remote',
        remoteFlag: /\bremote\b/i.test(manualLocation),
        salary: manualSalary.trim(),
        applyUrl: manualUrl.trim(),
        description: manualDescription.trim(),
        source: 'manual',
      });
      setManualTitle('');
      setManualCompany('');
      setManualSalary('');
      setManualUrl('');
      setManualDescription('');
      await onRefreshAll();
      onNotice('Saved and scored manual job posting.');
    } catch (err) {
      onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Job Discovery Sources and Watchers"
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-[var(--card)] border border-[var(--border)] rounded-lg flex flex-col">
        <div className="px-6 py-4 border-b border-[var(--border)] flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-lg font-semibold">Discovery Sources &amp; Watchers</h2>
            <p className="text-xs text-[var(--muted-foreground)]">
              Manage free ATS boards, aggregators, Playwright search connectors, career watchers,
              and alert ingestion.
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close sources modal">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="px-6 pt-3 border-b border-[var(--border)] flex items-center gap-1 overflow-x-auto shrink-0">
          {(
            [
              { id: 'connectors', label: `Connectors (${connectors.length})` },
              { id: 'companies', label: `Company ATS (${companies.length})` },
              { id: 'watchers', label: `Career Watchers (${watchers.length})` },
              { id: 'alerts', label: 'Alerts & Manual Add' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.id
                  ? 'border-[var(--accent)] text-[var(--foreground)]'
                  : 'border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {tab === 'connectors' && (
            <div className="divide-y divide-[var(--border)]">
              {connectors.map((c) => (
                <div
                  key={c.id}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{c.name}</span>
                      <span className="text-xs font-mono text-[var(--muted-foreground)]">
                        {c.tier} · every {c.intervalMinutes}m
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                      Status: {c.lastStatus} · {c.lastMessage}
                      {c.lastRunAt ? ` · Last run ${new Date(c.lastRunAt).toLocaleTimeString()}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleSyncConnector(c.id)}
                      disabled={busyId !== null}
                      aria-label={`Sync ${c.name}`}
                    >
                      {busyId === `sync-${c.id}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      Sync
                    </Button>
                    <Switch
                      checked={c.enabled}
                      onCheckedChange={(checked) => handleToggleConnector(c.id, checked)}
                      aria-label={`Enable ${c.name}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === 'companies' && (
            <div className="space-y-6">
              <div className="space-y-3 pb-5 border-b border-[var(--border)]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">Auto-Discover Company ATS Slug</h3>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      Paste a company name or Greenhouse/Lever/Ashby/SmartRecruiters/Recruitee
                      careers URL.
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleSeedOpenBoards}
                    disabled={busyId !== null}
                  >
                    <Building2 className="h-3.5 w-3.5" />
                    Load Starter Open Boards
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Input
                    value={discoverQuery}
                    onChange={(e) => setDiscoverQuery(e.target.value)}
                    placeholder="e.g. stripe or https://jobs.ashbyhq.com/linear"
                    aria-label="Auto-discover company ATS input"
                  />
                  <Button
                    variant="accent"
                    size="sm"
                    onClick={handleAutoDiscover}
                    disabled={busyId === 'autodiscover'}
                  >
                    {busyId === 'autodiscover' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Search className="h-3.5 w-3.5" />
                    )}
                    Auto-Discover
                  </Button>
                </div>
                {discoveredBoards.length > 0 && (
                  <div className="divide-y divide-[var(--border)] border-t border-[var(--border)] pt-2">
                    {discoveredBoards.map((b) => (
                      <div
                        key={`${b.atsType}-${b.slug}`}
                        className="py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <span className="font-medium">{b.companyName}</span>{' '}
                          <span className="font-mono text-[var(--muted-foreground)]">
                            {b.atsType}:{b.slug} · {b.jobCount} jobs{' '}
                            {b.verified ? '· Verified' : ''}
                          </span>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleAddCompany(b)}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Add Board
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-3 pb-5 border-b border-[var(--border)]">
                <h3 className="text-sm font-semibold">Add Company ATS Manually</h3>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <Label htmlFor="co-name">Company</Label>
                    <Input
                      id="co-name"
                      value={newCompanyName}
                      onChange={(e) => setNewCompanyName(e.target.value)}
                      placeholder="Acme Labs"
                    />
                  </div>
                  <div>
                    <Label htmlFor="co-ats">ATS Provider</Label>
                    <Select
                      id="co-ats"
                      value={newCompanyAts}
                      onChange={(e) => setNewCompanyAts(e.target.value as AtsProviderType)}
                    >
                      <option value="greenhouse">Greenhouse</option>
                      <option value="lever">Lever</option>
                      <option value="ashby">Ashby</option>
                      <option value="workable">Workable</option>
                      <option value="smartrecruiters">SmartRecruiters</option>
                      <option value="recruitee">Recruitee</option>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="co-slug">Board Slug</Label>
                    <Input
                      id="co-slug"
                      value={newCompanySlug}
                      onChange={(e) => setNewCompanySlug(e.target.value)}
                      placeholder="acmelabs"
                    />
                  </div>
                  <div className="flex items-end">
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() =>
                        handleAddCompany({
                          companyName: newCompanyName,
                          atsType: newCompanyAts,
                          slug: newCompanySlug,
                          careersUrl: newCompanyUrl,
                        })
                      }
                      disabled={!newCompanyName.trim() || !newCompanySlug.trim()}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Company
                    </Button>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-[var(--border)]">
                {companies.length === 0 ? (
                  <p className="text-xs text-[var(--muted-foreground)] py-4">
                    No companies watched yet. Add a board above or load starter open ATS boards.
                  </p>
                ) : (
                  companies.map((co) => (
                    <div key={co.id} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{co.companyName}</div>
                        <div className="text-xs font-mono text-[var(--muted-foreground)]">
                          {co.atsType}:{co.slug}
                          {co.etag ? ' · ETag cached' : ''}
                          {co.lastSyncedAt
                            ? ` · Synced ${new Date(co.lastSyncedAt).toLocaleTimeString()}`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Switch
                          checked={co.enabled}
                          onCheckedChange={async (checked) => {
                            await ipcClient.invoke('companies:toggle', {
                              id: co.id,
                              enabled: checked,
                            });
                            await onRefreshAll();
                          }}
                          aria-label={`Toggle ${co.companyName}`}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={async () => {
                            await ipcClient.invoke('companies:delete', { id: co.id });
                            await onRefreshAll();
                          }}
                          aria-label={`Delete ${co.companyName}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'watchers' && (
            <div className="space-y-5">
              <div className="space-y-3 pb-4 border-b border-[var(--border)]">
                <h3 className="text-sm font-semibold">Add Career Page Watcher (DOM / JSON-LD)</h3>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Paste any company careers page URL. AutoApply parses schema.org JobPosting JSON-LD
                  and job links, diffing snapshots to surface new roles and mark removed roles
                  closed.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <Label htmlFor="watch-label">Company / Label</Label>
                    <Input
                      id="watch-label"
                      value={watcherLabel}
                      onChange={(e) => setWatcherLabel(e.target.value)}
                      placeholder="OpenAI Careers"
                    />
                  </div>
                  <div className="sm:col-span-2 flex gap-2 items-end">
                    <div className="flex-1">
                      <Label htmlFor="watch-url">Careers Page URL</Label>
                      <Input
                        id="watch-url"
                        value={watcherUrl}
                        onChange={(e) => setWatcherUrl(e.target.value)}
                        placeholder="https://example.com/careers"
                      />
                    </div>
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={handleCreateWatcher}
                      disabled={!watcherLabel.trim() || !watcherUrl.trim()}
                    >
                      <Globe className="h-3.5 w-3.5" />
                      Watch URL
                    </Button>
                  </div>
                </div>
              </div>

              <div className="divide-y divide-[var(--border)]">
                {watchers.length === 0 ? (
                  <p className="text-xs text-[var(--muted-foreground)] py-4">
                    No career page watchers configured yet.
                  </p>
                ) : (
                  watchers.map((w) => (
                    <div key={w.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{w.label}</div>
                        <div className="text-xs font-mono text-[var(--muted-foreground)] truncate">
                          {w.url} · {w.jobsFound} found
                          {w.lastSnapshotHash ? ` · hash ${w.lastSnapshotHash.slice(0, 8)}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleRunWatcher(w.id)}
                          disabled={busyId === `watcher-${w.id}`}
                        >
                          {busyId === `watcher-${w.id}` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          Check Diff
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={async () => {
                            await ipcClient.invoke('watchers:delete', { id: w.id });
                            await onRefreshAll();
                          }}
                          aria-label={`Delete watcher ${w.label}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'alerts' && (
            <div className="space-y-6">
              <div className="space-y-3 pb-5 border-b border-[var(--border)]">
                <h3 className="text-sm font-semibold">
                  Ingest Email / Telegram / Reddit Job Alerts
                </h3>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Paste LinkedIn/Naukri/Indeed alert emails (HTML or text), Telegram job channel
                  messages, or Reddit r/forhire RSS/posts.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="alert-channel">Alert Source</Label>
                    <Select
                      id="alert-channel"
                      value={alertChannel}
                      onChange={(e) =>
                        setAlertChannel(e.target.value as 'email' | 'telegram' | 'reddit')
                      }
                    >
                      <option value="email">Email Alert (LinkedIn / Naukri / Indeed)</option>
                      <option value="telegram">Telegram Job Channel</option>
                      <option value="reddit">Reddit Hiring Post / RSS</option>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="alert-label">Source Label (Optional)</Label>
                    <Input
                      id="alert-label"
                      value={alertLabel}
                      onChange={(e) => setAlertLabel(e.target.value)}
                      placeholder="LinkedIn Daily Digest"
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="alert-raw">Alert Content</Label>
                  <Textarea
                    id="alert-raw"
                    rows={4}
                    value={alertText}
                    onChange={(e) => setAlertText(e.target.value)}
                    placeholder="Paste job alert email HTML/text, Telegram post, or Reddit Atom/RSS feed..."
                  />
                </div>
                <Button
                  variant="accent"
                  size="sm"
                  onClick={handleIngestAlert}
                  disabled={alertText.trim().length < 10 || busyId === 'ingest-alert'}
                >
                  <Mail className="h-3.5 w-3.5" />
                  Parse &amp; Ingest Alerts
                </Button>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">Add Direct Job URL Manually</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor="m-title">Job Title</Label>
                    <Input
                      id="m-title"
                      value={manualTitle}
                      onChange={(e) => setManualTitle(e.target.value)}
                      placeholder="Senior Full-Stack Engineer"
                    />
                  </div>
                  <div>
                    <Label htmlFor="m-company">Company</Label>
                    <Input
                      id="m-company"
                      value={manualCompany}
                      onChange={(e) => setManualCompany(e.target.value)}
                      placeholder="Example Corp"
                    />
                  </div>
                  <div>
                    <Label htmlFor="m-loc">Location</Label>
                    <Input
                      id="m-loc"
                      value={manualLocation}
                      onChange={(e) => setManualLocation(e.target.value)}
                      placeholder="Remote"
                    />
                  </div>
                  <div>
                    <Label htmlFor="m-sal">Salary (Optional)</Label>
                    <Input
                      id="m-sal"
                      value={manualSalary}
                      onChange={(e) => setManualSalary(e.target.value)}
                      placeholder="$140,000 - $175,000"
                    />
                  </div>
                </div>
                <div>
                  <Label htmlFor="m-url">Apply URL</Label>
                  <Input
                    id="m-url"
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="https://boards.greenhouse.io/company/jobs/12345"
                  />
                </div>
                <div>
                  <Label htmlFor="m-desc">Job Description</Label>
                  <Textarea
                    id="m-desc"
                    rows={4}
                    value={manualDescription}
                    onChange={(e) => setManualDescription(e.target.value)}
                    placeholder="Paste full job description for Phase 3 skill & project matching..."
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCreateManualJob}
                  disabled={
                    !manualTitle.trim() ||
                    !manualCompany.trim() ||
                    !manualUrl.trim() ||
                    manualDescription.trim().length < 10
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Save &amp; Score Job
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
