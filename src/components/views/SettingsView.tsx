import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertOctagon,
  Archive,
  Bell,
  CheckCircle2,
  Download,
  Loader2,
  Mail,
  PlugZap,
  Save,
  Shield,
  Zap,
} from 'lucide-react';
import type {
  ApplyMode,
  ApplySourceKey,
  AppSettings,
  LlmProviderId,
  LlmTestConnectionResult,
  SecretStatus,
  WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

interface SettingsViewProps {
  settings: AppSettings;
  secrets: SecretStatus;
  stats: WorkspaceStats | null;
  onSaveSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onRefreshData: () => Promise<void>;
}

export function SettingsView({
  settings,
  secrets,
  stats,
  onSaveSettings,
  onRefreshData,
}: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [testingProvider, setTestingProvider] = useState<LlmProviderId | null>(null);
  const [testResults, setTestResults] = useState<
    Partial<Record<LlmProviderId, LlmTestConnectionResult>>
  >({});
  const [smtpPasswordInput, setSmtpPasswordInput] = useState('');
  const [gmailTokenInput, setGmailTokenInput] = useState('');
  const [imapPasswordInput, setImapPasswordInput] = useState('');
  const [smtpTestMsg, setSmtpTestMsg] = useState<string | null>(null);
  const [imapTestMsg, setImapTestMsg] = useState<string | null>(null);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [testingImap, setTestingImap] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [backupResultMsg, setBackupResultMsg] = useState<string | null>(null);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const handleExportBackupZip = async () => {
    setExportingBackup(true);
    setBackupResultMsg(null);
    try {
      const res = await ipcClient.invoke('backup:exportZip');
      const binary = atob(res.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: res.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      const kb = Math.max(1, Math.round(res.sizeBytes / 1024));
      setBackupResultMsg(
        `Exported ${res.fileName} (${kb} KB, ${res.includedFiles.length} file(s))${res.savedPath ? ` · Saved copy: ${res.savedPath}` : ''}`
      );
      await onRefreshData();
    } catch (err) {
      setBackupResultMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingBackup(false);
    }
  };

  const handleSaveEmailSecret = async (
    key: 'smtp_password' | 'gmail_access_token' | 'imap_password',
    value: string
  ) => {
    if (!value.trim()) return;
    await ipcClient.invoke('settings:setSecret', { key, value: value.trim() });
    if (key === 'smtp_password') setSmtpPasswordInput('');
    else if (key === 'gmail_access_token') setGmailTokenInput('');
    else setImapPasswordInput('');
    await onRefreshData();
    setSaveFeedback('Encrypted email credential saved to local vault.');
  };

  const handleTestImap = async () => {
    setTestingImap(true);
    setImapTestMsg(null);
    try {
      await onSaveSettings({
        imapHost: form.imapHost,
        imapPort: form.imapPort,
        imapSecure: form.imapSecure,
        imapUser: form.imapUser,
        imapMailbox: form.imapMailbox,
      });
      const res = await ipcClient.invoke('inbox:testImap');
      setImapTestMsg(res.ok ? `OK: ${res.message}` : `Error: ${res.message}`);
    } catch (err) {
      setImapTestMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingImap(false);
    }
  };

  const handleTestSmtp = async () => {
    setTestingSmtp(true);
    setSmtpTestMsg(null);
    try {
      await onSaveSettings({
        emailTransport: form.emailTransport,
        smtpHost: form.smtpHost,
        smtpPort: form.smtpPort,
        smtpSecure: form.smtpSecure,
        smtpUser: form.smtpUser,
        smtpFromEmail: form.smtpFromEmail,
      });
      const res = await ipcClient.invoke('apply:testSmtp');
      setSmtpTestMsg(res.ok ? `OK: ${res.message}` : `Error: ${res.message}`);
    } catch (err) {
      setSmtpTestMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveFeedback(null);
    try {
      await onSaveSettings(form);
      setSaveFeedback('Settings saved to encrypted local store.');
      await onRefreshData();
    } catch (err) {
      setSaveFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async (provider: LlmProviderId) => {
    setTestingProvider(provider);
    try {
      await onSaveSettings({
        ollamaBaseUrl: form.ollamaBaseUrl,
        ollamaChatModel: form.ollamaChatModel,
        ollamaEmbedModel: form.ollamaEmbedModel,
        geminiModel: form.geminiModel,
        geminiEmbedModel: form.geminiEmbedModel,
        groqModel: form.groqModel,
      });

      const model =
        provider === 'ollama'
          ? form.ollamaChatModel
          : provider === 'gemini'
            ? form.geminiModel
            : form.groqModel;

      const res = await ipcClient.invoke('llm:testConnection', {
        provider,
        ollamaBaseUrl: provider === 'ollama' ? form.ollamaBaseUrl : undefined,
        model,
      });
      setTestResults((prev) => ({ ...prev, [provider]: res }));
      await onRefreshData();
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [provider]: {
          provider,
          ok: false,
          latencyMs: 0,
          model: form.activeProvider,
          message: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      setTestingProvider(null);
    }
  };

  const renderTestBanner = (provider: LlmProviderId) => {
    const result = testResults[provider];
    if (!result) return null;
    return (
      <div
        className={cn(
          'mt-3 rounded-md border p-3 text-xs space-y-1',
          result.ok
            ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
            : 'border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/30 text-red-800 dark:text-red-300'
        )}
      >
        <div className="flex items-center justify-between gap-2 font-medium">
          <span className="inline-flex items-center gap-1.5">
            {result.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            {result.ok ? 'Connection Verified' : 'Connection Failed'}
          </span>
          <span className="font-mono tabular-nums">{result.latencyMs} ms</span>
        </div>
        <div>{result.message}</div>
        {result.sampleOutput && (
          <pre className="font-mono text-[11px] bg-black/5 dark:bg-white/5 rounded p-2 overflow-x-auto">
            {result.sampleOutput}
          </pre>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Configure local and free-tier LLM providers, background tray behavior, and rate limits.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {saveFeedback && (
            <span className="text-xs text-[var(--muted-foreground)]">{saveFeedback}</span>
          )}
          <Button variant="accent" size="sm" onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Settings
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Active LLM Provider</CardTitle>
          <CardDescription>
            Ollama runs locally by default. Gemini and Groq are available as free-tier providers with
            retry/backoff and Zod JSON schema validation.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(
              [
                { id: 'ollama', title: 'Ollama (Default)', desc: '100% local models, zero network' },
                { id: 'gemini', title: 'Gemini Free Tier', desc: 'gemini-4-hydrogen & embeddings' },
                { id: 'groq', title: 'Groq Free Tier', desc: 'Fast Llama 3.3 inference' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setForm((f) => ({ ...f, activeProvider: opt.id }))}
                className={cn(
                  'p-3.5 rounded-md border text-left transition-colors cursor-pointer',
                  form.activeProvider === opt.id
                    ? 'border-[var(--accent)] bg-[var(--secondary)]'
                    : 'border-[var(--border)] hover:bg-[var(--secondary)]/50'
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">{opt.title}</span>
                  {form.activeProvider === opt.id && (
                    <span className="text-xs font-medium text-[var(--accent)]">Selected</span>
                  )}
                </div>
                <div className="text-xs text-[var(--muted-foreground)] mt-1">{opt.desc}</div>
              </button>
            ))}
          </div>

          <div className="border-t border-[var(--border)] pt-5 space-y-6">
            <div>
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h4 className="text-sm font-semibold">Ollama Configuration</h4>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Local daemon endpoint and models for generation and embeddings
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleTestConnection('ollama')}
                  disabled={testingProvider !== null}
                >
                  {testingProvider === 'ollama' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="h-3.5 w-3.5" />
                  )}
                  Test Connection
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ollama-url">Base URL</Label>
                  <Input
                    id="ollama-url"
                    value={form.ollamaBaseUrl}
                    onChange={(e) => setForm((f) => ({ ...f, ollamaBaseUrl: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ollama-chat-model">Chat Model</Label>
                  <Input
                    id="ollama-chat-model"
                    value={form.ollamaChatModel}
                    onChange={(e) => setForm((f) => ({ ...f, ollamaChatModel: e.target.value }))}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ollama-embed-model">Embedding Model</Label>
                  <Input
                    id="ollama-embed-model"
                    value={form.ollamaEmbedModel}
                    onChange={(e) => setForm((f) => ({ ...f, ollamaEmbedModel: e.target.value }))}
                  />
                </div>
              </div>
              {renderTestBanner('ollama')}
            </div>

            <div className="border-t border-[var(--border)] pt-5">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h4 className="text-sm font-semibold">Google Gemini Configuration</h4>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Credential status:{' '}
                    <span className="font-mono">
                      {secrets.geminiKeyConfigured
                        ? 'Configured (Environment / SafeStorage)'
                        : 'Not configured'}
                    </span>
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleTestConnection('gemini')}
                  disabled={testingProvider !== null}
                >
                  {testingProvider === 'gemini' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="h-3.5 w-3.5" />
                  )}
                  Test Connection
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="gemini-model">Generation Model</Label>
                  <Select
                    id="gemini-model"
                    value={form.geminiModel}
                    onChange={(e) => setForm((f) => ({ ...f, geminiModel: e.target.value }))}
                  >
                    <option value="gemini-4-hydrogen">gemini-4-hydrogen (Free Default)</option>
                    <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="gemini-embed-model">Embedding Model</Label>
                  <Select
                    id="gemini-embed-model"
                    value={form.geminiEmbedModel}
                    onChange={(e) => setForm((f) => ({ ...f, geminiEmbedModel: e.target.value }))}
                  >
                    <option value="gemini-embedding-2">gemini-embedding-2</option>
                  </Select>
                </div>
              </div>
              {renderTestBanner('gemini')}
            </div>

            <div className="border-t border-[var(--border)] pt-5">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h4 className="text-sm font-semibold">Groq Configuration</h4>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Credential status:{' '}
                    <span className="font-mono">
                      {secrets.groqKeyConfigured
                        ? 'Configured (Environment / SafeStorage)'
                        : 'Not configured (set GROQ_API_KEY)'}
                    </span>
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleTestConnection('groq')}
                  disabled={testingProvider !== null}
                >
                  {testingProvider === 'groq' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="h-3.5 w-3.5" />
                  )}
                  Test Connection
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="groq-model">Chat Model</Label>
                  <Select
                    id="groq-model"
                    value={form.groqModel}
                    onChange={(e) => setForm((f) => ({ ...f, groqModel: e.target.value }))}
                  >
                    <option value="llama-3.3-70b-versatile">llama-3.3-70b-versatile</option>
                    <option value="llama-3.1-8b-instant">llama-3.1-8b-instant</option>
                  </Select>
                </div>
              </div>
              {renderTestBanner('groq')}
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Desktop Tray &amp; Appearance</CardTitle>
            <CardDescription>
              Background persistence and workspace theme preferences
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Run in Background (System Tray)</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Keep scheduled job checks running from the OS tray
                </div>
              </div>
              <Switch
                aria-label="Toggle Run in Background"
                checked={form.runInBackgroundTray}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, runInBackgroundTray: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Minimize to Tray on Close</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Hide desktop window instead of quitting on close click
                </div>
              </div>
              <Switch
                aria-label="Toggle Minimize to Tray on Close"
                checked={form.minimizeToTrayOnClose}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, minimizeToTrayOnClose: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-4 pt-2 border-t border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Dark Mode</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Switch workspace between light and slate dark theme
                </div>
              </div>
              <Switch
                aria-label="Toggle Dark Mode"
                checked={form.theme === 'dark'}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, theme: checked ? 'dark' : 'light' }))
                }
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Rate Limiter &amp; Encrypted Storage</CardTitle>
            <CardDescription>
              Guardrails for external actions and local vault diagnostics
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="rate-min">Max Actions / Min</Label>
                <Input
                  id="rate-min"
                  type="number"
                  min={1}
                  max={60}
                  value={form.maxExternalActionsPerMinute}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      maxExternalActionsPerMinute: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rate-day">Max Actions / Day</Label>
                <Input
                  id="rate-day"
                  type="number"
                  min={1}
                  max={500}
                  value={form.maxExternalActionsPerDay}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      maxExternalActionsPerDay: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                />
              </div>
            </div>

            <div className="border-t border-[var(--border)] pt-3 space-y-1.5 text-xs text-[var(--muted-foreground)]">
              <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
                <Shield className="h-3.5 w-3.5 text-[var(--accent)]" />
                Vault Backend: <span className="font-mono">{secrets.encryptionBackend}</span>
              </div>
              <div className="truncate font-mono" title={stats?.dbPath}>
                DB: {stats?.dbPath ?? './data/autoapply.db'}
              </div>
              <div className="truncate font-mono" title={stats?.logFilePath}>
                Log: {stats?.logFilePath ?? './data/logs/autoapply.log'}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Job Discovery Scheduler &amp; Matching Thresholds</CardTitle>
          <CardDescription>
            Configure polling intervals with jitter, persistent Playwright profile directory, and
            0–100 eligibility cutoffs.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium">Background Discovery Polling</div>
              <div className="text-xs text-[var(--muted-foreground)]">
                Poll fast ATS APIs, aggregators, and browser sources automatically
              </div>
            </div>
            <Switch
              aria-label="Toggle Background Discovery Polling"
              checked={form.schedulerEnabled}
              onCheckedChange={(checked) => setForm((f) => ({ ...f, schedulerEnabled: checked }))}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="elig-thresh">Eligible Cutoff</Label>
              <Input
                id="elig-thresh"
                type="number"
                min={0}
                max={100}
                value={form.matchEligibilityThreshold}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    matchEligibilityThreshold: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="border-thresh">Review Floor</Label>
              <Input
                id="border-thresh"
                type="number"
                min={0}
                max={100}
                value={form.matchBorderlineThreshold}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    matchBorderlineThreshold: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fast-poll">ATS Poll (5–10m)</Label>
              <Input
                id="fast-poll"
                type="number"
                min={5}
                max={10}
                value={form.fastPollMinutes}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    fastPollMinutes: Math.min(10, Math.max(5, Number(e.target.value) || 5)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="agg-poll">Aggregator (15–30m)</Label>
              <Input
                id="agg-poll"
                type="number"
                min={15}
                max={30}
                value={form.aggregatorPollMinutes}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    aggregatorPollMinutes: Math.min(30, Math.max(15, Number(e.target.value) || 15)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="browser-poll">Browser (30–60m)</Label>
              <Input
                id="browser-poll"
                type="number"
                min={30}
                max={60}
                value={form.browserPollMinutes}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    browserPollMinutes: Math.min(60, Math.max(30, Number(e.target.value) || 30)),
                  }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border)]">
            <div className="space-y-1.5">
              <Label htmlFor="disc-keywords">Default Discovery Keywords</Label>
              <Input
                id="disc-keywords"
                value={form.discoveryKeywords}
                onChange={(e) => setForm((f) => ({ ...f, discoveryKeywords: e.target.value }))}
                placeholder="Uses Profile target roles when empty"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw-profile">Playwright Persistent Profile Directory</Label>
              <Input
                id="pw-profile"
                value={form.playwrightProfileDir}
                onChange={(e) => setForm((f) => ({ ...f, playwrightProfileDir: e.target.value }))}
              />
            </div>
          </div>

          <div className="text-xs text-[var(--muted-foreground)] flex flex-wrap gap-4 pt-1">
            <span>
              Adzuna Free API:{' '}
              <span className="font-mono">
                {secrets.adzunaConfigured ? 'Configured' : 'Not set (ADZUNA_APP_ID / ADZUNA_APP_KEY)'}
              </span>
            </span>
            <span>
              Jooble Free API:{' '}
              <span className="font-mono">
                {secrets.joobleConfigured ? 'Configured' : 'Not set (JOOBLE_API_KEY)'}
              </span>
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertOctagon className="h-4 w-4 text-[var(--accent)]" />
            Apply Engine Safety Rails &amp; Per-Source Modes
          </CardTitle>
          <CardDescription>
            Control global Kill Switch, Dry-Run simulation, working-hours window, inter-application
            random delays, daily caps, and default review-first vs auto vs manual modes.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Global Kill Switch</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Immediately abort &amp; pause queue
                </div>
              </div>
              <Switch
                aria-label="Settings Kill Switch"
                checked={form.applyKillSwitch}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, applyKillSwitch: checked }))}
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Dry-Run Mode</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Map forms &amp; previews without submit
                </div>
              </div>
              <Switch
                aria-label="Settings Dry-Run Mode"
                checked={form.applyDryRun}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, applyDryRun: checked }))}
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Working-Hours Window</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Restrict auto runs to daytime hours
                </div>
              </div>
              <Switch
                aria-label="Toggle Working Hours Window"
                checked={form.applyWorkHoursEnabled}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, applyWorkHoursEnabled: checked }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="delay-min">Min Delay (sec)</Label>
              <Input
                id="delay-min"
                type="number"
                min={0}
                max={600}
                value={form.applyMinDelaySec}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    applyMinDelaySec: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="delay-max">Max Delay (sec)</Label>
              <Input
                id="delay-max"
                type="number"
                min={0}
                max={900}
                value={form.applyMaxDelaySec}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    applyMaxDelaySec: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="work-start">Work Hour Start (0–23)</Label>
              <Input
                id="work-start"
                type="number"
                min={0}
                max={23}
                value={form.applyWorkHoursStart}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    applyWorkHoursStart: Math.min(23, Math.max(0, Number(e.target.value) || 0)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="work-end">Work Hour End (1–24)</Label>
              <Input
                id="work-end"
                type="number"
                min={1}
                max={24}
                value={form.applyWorkHoursEnd}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    applyWorkHoursEnd: Math.min(24, Math.max(1, Number(e.target.value) || 19)),
                  }))
                }
              />
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-4 space-y-2">
            <div className="text-xs font-semibold">Per-Platform Apply Modes &amp; Daily Caps</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(Object.keys(form.applyModeBySource) as ApplySourceKey[]).map((src) => (
                <div
                  key={src}
                  className="p-2.5 rounded-md border border-[var(--border)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-semibold uppercase">{src}</div>
                    <Select
                      aria-label={`Apply mode for ${src}`}
                      value={form.applyModeBySource[src]}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          applyModeBySource: {
                            ...f.applyModeBySource,
                            [src]: e.target.value as ApplyMode,
                          },
                        }))
                      }
                      className="mt-1 h-8 text-xs"
                    >
                      <option value="review_first">Review First (Default)</option>
                      <option value="auto">Auto</option>
                      <option value="manual">Manual</option>
                    </Select>
                  </div>
                  <div className="w-20 space-y-1">
                    <span className="text-[11px] text-[var(--muted-foreground)] block">Daily Cap</span>
                    <Input
                      aria-label={`Daily cap for ${src}`}
                      type="number"
                      min={1}
                      max={200}
                      value={form.applyDailyCaps[src]}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          applyDailyCaps: {
                            ...f.applyDailyCaps,
                            [src]: Math.max(1, Number(e.target.value) || 1),
                          },
                        }))
                      }
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-semibold flex items-center gap-1.5">
                  <Mail className="h-4 w-4" />
                  Email Apply Transport (SMTP / Gmail API)
                </h4>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Used when a job posting asks to send resumes via email. Credentials are encrypted
                  locally.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleTestSmtp()}
                disabled={testingSmtp}
              >
                {testingSmtp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Verify Email'}
              </Button>
            </div>

            {smtpTestMsg && (
              <div className="text-xs rounded border border-[var(--border)] bg-[var(--secondary)]/50 px-3 py-2">
                {smtpTestMsg}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="email-transport">Transport</Label>
                <Select
                  id="email-transport"
                  value={form.emailTransport}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      emailTransport: e.target.value as 'smtp' | 'gmail_api',
                    }))
                  }
                >
                  <option value="smtp">SMTP (nodemailer)</option>
                  <option value="gmail_api">Gmail REST API (OAuth Token)</option>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp-host">SMTP Host</Label>
                <Input
                  id="smtp-host"
                  value={form.smtpHost}
                  onChange={(e) => setForm((f) => ({ ...f, smtpHost: e.target.value }))}
                  placeholder="smtp.gmail.com"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp-port">SMTP Port</Label>
                <Input
                  id="smtp-port"
                  type="number"
                  value={form.smtpPort}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, smtpPort: Number(e.target.value) || 587 }))
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="smtp-user">SMTP Username</Label>
                <Input
                  id="smtp-user"
                  value={form.smtpUser}
                  onChange={(e) => setForm((f) => ({ ...f, smtpUser: e.target.value }))}
                  placeholder="you@gmail.com"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="smtp-from">From Email</Label>
                <Input
                  id="smtp-from"
                  value={form.smtpFromEmail}
                  onChange={(e) => setForm((f) => ({ ...f, smtpFromEmail: e.target.value }))}
                  placeholder="Ada Lovelace <you@gmail.com>"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="smtp-pass">
                  SMTP App Password ({secrets.smtpPasswordConfigured ? 'Configured' : 'Not set'})
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="smtp-pass"
                    type="password"
                    value={smtpPasswordInput}
                    onChange={(e) => setSmtpPasswordInput(e.target.value)}
                    placeholder="Save encrypted SMTP password"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleSaveEmailSecret('smtp_password', smtpPasswordInput)}
                  >
                    Save
                  </Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="gmail-token">
                  Gmail OAuth Token ({secrets.gmailTokenConfigured ? 'Configured' : 'Not set'})
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="gmail-token"
                    type="password"
                    value={gmailTokenInput}
                    onChange={(e) => setGmailTokenInput(e.target.value)}
                    placeholder="Save encrypted OAuth access token"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void handleSaveEmailSecret('gmail_access_token', gmailTokenInput)}
                  >
                    Save
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <div>
            <CardTitle>Inbox Tracker, Auto-Ghost &amp; IMAP Polling</CardTitle>
            <CardDescription>
              Configure 5-minute background inbox sync, automatic ghosting threshold (days), reply
              auto-send guard, and IMAP server credentials.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleTestImap()}
            disabled={testingImap}
          >
            {testingImap ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Test IMAP'}
          </Button>
        </CardHeader>
        <CardContent className="space-y-5">
          {imapTestMsg && (
            <div className="text-xs rounded border border-[var(--border)] bg-[var(--secondary)]/50 px-3 py-2">
              {imapTestMsg}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Background Inbox Polling</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Poll IMAP / Gmail periodically for application updates
                </div>
              </div>
              <Switch
                aria-label="Toggle Inbox Polling"
                checked={form.inboxPollEnabled}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, inboxPollEnabled: checked }))
                }
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Auto-Send Scheduling Confirmations</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Default OFF — only auto-reply to explicit time-slot confirmations
                </div>
              </div>
              <Switch
                aria-label="Toggle Auto-Send Scheduling Replies"
                checked={form.inboxAutoSendSchedulingReplies}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, inboxAutoSendSchedulingReplies: checked }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="inbox-poll-min">Poll Interval (minutes)</Label>
              <Input
                id="inbox-poll-min"
                type="number"
                min={1}
                max={60}
                value={form.inboxPollMinutes}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    inboxPollMinutes: Math.min(60, Math.max(1, Number(e.target.value) || 5)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="auto-ghost-days">Auto-Ghost After (days)</Label>
              <Input
                id="auto-ghost-days"
                type="number"
                min={1}
                max={180}
                value={form.autoGhostAfterDays}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    autoGhostAfterDays: Math.min(180, Math.max(1, Number(e.target.value) || 21)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="imap-mailbox">IMAP Mailbox Folder</Label>
              <Input
                id="imap-mailbox"
                value={form.imapMailbox}
                onChange={(e) => setForm((f) => ({ ...f, imapMailbox: e.target.value }))}
                placeholder="INBOX"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--border)]">
            <div className="space-y-1.5">
              <Label htmlFor="imap-host">IMAP Host</Label>
              <Input
                id="imap-host"
                value={form.imapHost}
                onChange={(e) => setForm((f) => ({ ...f, imapHost: e.target.value }))}
                placeholder="imap.gmail.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="imap-port">IMAP Port</Label>
              <Input
                id="imap-port"
                type="number"
                value={form.imapPort}
                onChange={(e) =>
                  setForm((f) => ({ ...f, imapPort: Number(e.target.value) || 993 }))
                }
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-5">
              <Label htmlFor="imap-secure">Use TLS/SSL (993)</Label>
              <Switch
                id="imap-secure"
                aria-label="Toggle IMAP TLS"
                checked={form.imapSecure}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, imapSecure: checked }))}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="imap-user">IMAP Username</Label>
              <Input
                id="imap-user"
                value={form.imapUser}
                onChange={(e) => setForm((f) => ({ ...f, imapUser: e.target.value }))}
                placeholder="you@example.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="imap-pass">
                IMAP Password / App Password (
                {secrets.imapPasswordConfigured ? 'Configured' : 'Not set'})
              </Label>
              <div className="flex gap-2">
                <Input
                  id="imap-pass"
                  type="password"
                  value={imapPasswordInput}
                  onChange={(e) => setImapPasswordInput(e.target.value)}
                  placeholder="Save encrypted IMAP password"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleSaveEmailSecret('imap_password', imapPasswordInput)}
                >
                  Save
                </Button>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-[var(--accent)]" />
            Autopilot Orchestrator &amp; Retry Policy
          </CardTitle>
          <CardDescription>
            Configure durable queue concurrency, poll cadence, exponential-backoff retries, ATS
            approval floor, and OS login startup.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4 p-3 rounded-md border border-[var(--border)]">
            <div>
              <div className="text-sm font-medium">Launch AutoApply at OS Login</div>
              <div className="text-xs text-[var(--muted-foreground)]">
                Automatically start the desktop app on system startup to resume Autopilot queues
              </div>
            </div>
            <Switch
              aria-label="Toggle Launch at Login"
              checked={form.launchAtLogin}
              onCheckedChange={(checked) => setForm((f) => ({ ...f, launchAtLogin: checked }))}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ap-concurrency">Concurrency (1–5)</Label>
              <Input
                id="ap-concurrency"
                type="number"
                min={1}
                max={5}
                value={form.autopilotConcurrency}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    autopilotConcurrency: Math.min(5, Math.max(1, Number(e.target.value) || 1)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ap-poll">Poll Interval (sec)</Label>
              <Input
                id="ap-poll"
                type="number"
                min={15}
                max={3600}
                value={form.autopilotPollSeconds}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    autopilotPollSeconds: Math.min(3600, Math.max(15, Number(e.target.value) || 60)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ap-retries">Max Retries (0–5)</Label>
              <Input
                id="ap-retries"
                type="number"
                min={0}
                max={5}
                value={form.autopilotMaxRetries}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    autopilotMaxRetries: Math.min(5, Math.max(0, Number(e.target.value) || 0)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ap-backoff">Backoff Base (sec)</Label>
              <Input
                id="ap-backoff"
                type="number"
                min={5}
                max={300}
                value={form.autopilotBackoffBaseSec}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    autopilotBackoffBaseSec: Math.min(300, Math.max(5, Number(e.target.value) || 30)),
                  }))
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ap-min-ats">Auto ATS Floor (0–100)</Label>
              <Input
                id="ap-min-ats"
                type="number"
                min={0}
                max={100}
                value={form.autopilotMinAtsScore}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    autopilotMinAtsScore: Math.min(100, Math.max(0, Number(e.target.value) || 65)),
                  }))
                }
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-[var(--accent)]" />
              Notifications Preferences
            </CardTitle>
            <CardDescription>
              Desktop OS alerts for interview invites, human attention gates, and failures
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3.5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Enable Desktop Notifications</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Master switch for OS native alerts
                </div>
              </div>
              <Switch
                aria-label="Toggle Desktop Notifications"
                checked={form.notificationsEnabled}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, notificationsEnabled: checked }))
                }
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Interview &amp; Offer Replies</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Notify immediately on interview invites or assessments
                </div>
              </div>
              <Switch
                aria-label="Toggle Interview Notifications"
                checked={form.notifyOnInterview}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, notifyOnInterview: checked }))
                }
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Human Attention &amp; Review Alerts</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Alert on CAPTCHA, unanswered questions, or low ATS score
                </div>
              </div>
              <Switch
                aria-label="Toggle Attention Notifications"
                checked={form.notifyOnAttentionNeeded}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, notifyOnAttentionNeeded: checked }))
                }
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Apply / Task Failures</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Alert when retries are exhausted on a pipeline stage
                </div>
              </div>
              <Switch
                aria-label="Toggle Failure Notifications"
                checked={form.notifyOnApplyFailure}
                onCheckedChange={(checked) =>
                  setForm((f) => ({ ...f, notifyOnApplyFailure: checked }))
                }
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Archive className="h-4 w-4 text-[var(--accent)]" />
              Data Export &amp; Local Backup
            </CardTitle>
            <CardDescription>
              Download a single .zip archive containing your SQLite database snapshot, tailored
              resumes/cover letters folder, and workspace manifest.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="text-xs text-[var(--muted-foreground)] space-y-1">
              <div>Included in archive:</div>
              <ul className="list-disc pl-4 space-y-0.5 font-mono">
                <li>autoapply.db (live WAL-safe SQLite backup)</li>
                <li>documents/ (generated tailored PDFs)</li>
                <li>backup-manifest.json (counts &amp; settings)</li>
              </ul>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExportBackupZip()}
              disabled={exportingBackup}
            >
              {exportingBackup ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Download Backup (.zip)
            </Button>

            {backupResultMsg && (
              <div className="text-xs rounded border border-[var(--border)] bg-[var(--secondary)]/50 px-3 py-2">
                {backupResultMsg}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
