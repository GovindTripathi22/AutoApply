import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertOctagon,
  Archive,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  Loader2,
  Mail,
  PlugZap,
  Save,
  Shield,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import type {
  ApplyMode,
  ApplySourceKey,
  AppSettings,
  LlmProviderId,
  LlmTestConnectionResult,
  SecretStatus,
  SlmStatus,
  WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { PlatformConnectionsCard } from '@/components/PlatformConnectionsCard';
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

const SOURCE_LABELS: Record<ApplySourceKey, string> = {
  linkedin: 'LinkedIn',
  naukri: 'Naukri',
  foundit: 'Foundit',
  instahyre: 'Instahyre',
  wellfound: 'Wellfound',
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
  email: 'Direct Email',
  fallback: 'Company Websites',
};

export function SettingsView({
  settings,
  secrets,
  stats,
  onSaveSettings,
  onRefreshData,
}: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [showAdvanced, setShowAdvanced] = useState(false);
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
  const [slmStatus, setSlmStatus] = useState<SlmStatus | null>(null);
  const [slmBusyModel, setSlmBusyModel] = useState<string | null>(null);
  const [slmMsg, setSlmMsg] = useState<string | null>(null);

  const loadSlmStatus = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('slm:getStatus');
      setSlmStatus(res);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    void loadSlmStatus();
  }, [loadSlmStatus]);

  const handleSelectSlmPreset = async (modelId: string) => {
    setSlmBusyModel(modelId);
    setSlmMsg(null);
    try {
      const next = await ipcClient.invoke('slm:selectPreset', { modelId });
      setSlmStatus(next);
      setForm((f) => ({ ...f, activeProvider: 'ollama', ollamaChatModel: modelId }));
      setSlmMsg(`Active Local SLM set to ${modelId} (${next.engineLabel}).`);
      await onRefreshData();
    } catch (err) {
      setSlmMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSlmBusyModel(null);
    }
  };

  const handlePullSlmModel = async (modelId: string) => {
    setSlmBusyModel(modelId);
    setSlmMsg(`Downloading ${modelId} via local Ollama...`);
    try {
      const res = await ipcClient.invoke('slm:pullModel', { modelId });
      setSlmStatus(res.status);
      setSlmMsg(res.message);
      await onRefreshData();
    } catch (err) {
      setSlmMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSlmBusyModel(null);
    }
  };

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
        `Saved backup ${res.fileName} (${kb} KB, ${res.includedFiles.length} file(s)).`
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
    setSaveFeedback('Email password saved securely on this device.');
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
      setImapTestMsg(res.ok ? `Connected: ${res.message}` : `Could not connect: ${res.message}`);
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
      setSmtpTestMsg(res.ok ? `Connected: ${res.message}` : `Could not connect: ${res.message}`);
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
      setSaveFeedback('Settings saved.');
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
            {result.ok ? 'Connected' : 'Connection Failed'}
          </span>
          <span className="font-mono tabular-nums">{result.latencyMs} ms</span>
        </div>
        <div>{result.message}</div>
      </div>
    );
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Choose your free AI assistant, decide when AutoApply asks before submitting, and manage
            alerts.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {saveFeedback && (
            <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              {saveFeedback}
            </span>
          )}
          <Button variant="accent" size="sm" onClick={handleSave} disabled={saving}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Settings
          </Button>
        </div>
      </div>

      {/* 1. AI Engine */}
      <Card>
        <CardHeader>
          <CardTitle>1. Free AI Assistant</CardTitle>
          <CardDescription>
            Pick which free AI writes your tailored resumes and checks job fit. Ollama runs privately
            on your own computer.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(
              [
                {
                  id: 'ollama',
                  title: 'Ollama (Default)',
                  desc: 'Runs privately on your computer',
                },
                {
                  id: 'gemini',
                  title: 'Google Gemini Free',
                  desc: 'Free Google AI cloud tier',
                },
                {
                  id: 'groq',
                  title: 'Groq Free',
                  desc: 'Fast free Llama 3.3 tier',
                },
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
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold">{opt.title}</span>
                  {form.activeProvider === opt.id && (
                    <span className="text-xs font-medium text-[var(--accent)]">Selected</span>
                  )}
                </div>
                <div className="text-xs text-[var(--muted-foreground)] mt-1">{opt.desc}</div>
              </button>
            ))}
          </div>

          <div className="border-t border-[var(--border)] pt-4 space-y-4">
            {form.activeProvider === 'ollama' && (
              <div>
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div>
                    <h4 className="text-sm font-semibold">Ollama Local Settings</h4>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      Uses Ollama running on your machine at {form.ollamaBaseUrl}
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
                    <Label htmlFor="ollama-url">Server Address</Label>
                    <Input
                      id="ollama-url"
                      value={form.ollamaBaseUrl}
                      onChange={(e) => setForm((f) => ({ ...f, ollamaBaseUrl: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="ollama-chat-model">Writing Model</Label>
                    <Input
                      id="ollama-chat-model"
                      value={form.ollamaChatModel}
                      onChange={(e) => setForm((f) => ({ ...f, ollamaChatModel: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="ollama-embed-model">Matching Model</Label>
                    <Input
                      id="ollama-embed-model"
                      value={form.ollamaEmbedModel}
                      onChange={(e) => setForm((f) => ({ ...f, ollamaEmbedModel: e.target.value }))}
                    />
                  </div>
                </div>
                {renderTestBanner('ollama')}
              </div>
            )}

            {form.activeProvider === 'gemini' && (
              <div>
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div>
                    <h4 className="text-sm font-semibold">Google Gemini Settings</h4>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      Key status:{' '}
                      {secrets.geminiKeyConfigured
                        ? 'Ready to use'
                        : 'Not set yet (add GEMINI_API_KEY in environment)'}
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
                    <Label htmlFor="gemini-model">Writing Model</Label>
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
                    <Label htmlFor="gemini-embed-model">Matching Model</Label>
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
            )}

            {form.activeProvider === 'groq' && (
              <div>
                <div className="flex items-center justify-between gap-3 mb-3">
                  <div>
                    <h4 className="text-sm font-semibold">Groq Free Settings</h4>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      Key status:{' '}
                      {secrets.groqKeyConfigured
                        ? 'Ready to use'
                        : 'Not set yet (add GROQ_API_KEY in environment)'}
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
                    <Label htmlFor="groq-model">Writing Model</Label>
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
            )}
          </div>

          {/* Local Small Language Model (SLM) Hub */}
          <div className="border-t border-[var(--border)] pt-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-[var(--accent)]" />
                  <h4 className="text-sm font-semibold">
                    Local Small Language Models (SLM) for Emails &amp; Outreach
                  </h4>
                </div>
                <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                  100% free lightweight models (1.5B–3.8B) that run privately on laptops for writing
                  founder outreach, cover notes, and replies. Works instantly via built-in
                  zero-fabrication composer even when Ollama is offline.
                </p>
              </div>
              {slmStatus && (
                <div className="text-xs shrink-0 text-right">
                  <div className="font-medium text-[var(--foreground)]">{slmStatus.engineLabel}</div>
                  <div
                    className={cn(
                      'text-[11px]',
                      slmStatus.ollamaRunning
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-[var(--muted-foreground)]'
                    )}
                  >
                    {slmStatus.ollamaRunning
                      ? `Ollama online · ${slmStatus.installedModels.length} model(s) installed`
                      : 'Ollama offline · Offline Composer active'}
                  </div>
                </div>
              )}
            </div>

            {slmBusyModel && <div className="h-1 w-full rounded-full google-aurora-bar" />}

            {slmMsg && (
              <div className="rounded-md border border-[var(--border)] bg-[var(--secondary)]/60 px-3 py-2 text-xs">
                {slmMsg}
              </div>
            )}

            {slmStatus && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {slmStatus.presets.map((preset) => {
                  const busy = slmBusyModel === preset.id;
                  return (
                    <div
                      key={preset.id}
                      className={cn(
                        'rounded-md border p-3.5 flex flex-col justify-between gap-3 transition-colors',
                        preset.active
                          ? 'border-[var(--accent)] bg-[var(--secondary)]/70'
                          : 'border-[var(--border)] bg-[var(--background)]'
                      )}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold">{preset.name}</span>
                          <span className="text-[11px] font-mono text-[var(--muted-foreground)]">
                            {preset.parameterSize}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {preset.downloadSize} · {preset.ramNeeded}
                        </div>
                        <p className="text-[11px] text-[var(--foreground)]/85 leading-relaxed pt-0.5">
                          {preset.bestFor}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                        <span
                          className={cn(
                            'text-[11px] font-medium',
                            preset.active
                              ? 'text-[var(--accent)]'
                              : preset.installed
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-[var(--muted-foreground)]'
                          )}
                        >
                          {preset.active
                            ? 'Active SLM'
                            : preset.installed
                              ? 'Installed'
                              : 'Not pulled'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {!preset.installed && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 text-[11px] px-2"
                              onClick={() => void handlePullSlmModel(preset.id)}
                              disabled={slmBusyModel !== null}
                            >
                              {busy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Download className="h-3 w-3" />
                              )}
                              Install
                            </Button>
                          )}
                          <Button
                            variant={preset.active ? 'outline' : 'accent'}
                            size="sm"
                            className="h-7 text-[11px] px-2.5"
                            onClick={() => void handleSelectSlmPreset(preset.id)}
                            disabled={slmBusyModel !== null || preset.active}
                          >
                            {preset.active ? 'Selected' : 'Use Model'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 2. How AutoApply Applies */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertOctagon className="h-4 w-4 text-[var(--accent)]" />
            2. How AutoApply Applies
          </CardTitle>
          <CardDescription>
            Choose whether each job site asks for your approval first, applies automatically, or
            stays manual.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex items-center justify-between gap-3 p-3.5 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Preview Mode (Do Not Submit)</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Fills out forms and captures screenshots without clicking submit
                </div>
              </div>
              <Switch
                aria-label="Settings Dry-Run Mode"
                checked={form.applyDryRun}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, applyDryRun: checked }))}
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-3.5 rounded-md border border-[var(--border)]">
              <div>
                <div className="text-sm font-medium">Emergency Stop</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Immediately pauses all outgoing applications
                </div>
              </div>
              <Switch
                aria-label="Settings Kill Switch"
                checked={form.applyKillSwitch}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, applyKillSwitch: checked }))}
              />
            </div>
          </div>

          <div className="border-t border-[var(--border)] pt-4 space-y-2.5">
            <div className="text-xs font-semibold">Settings by Job Site</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(Object.keys(form.applyModeBySource) as ApplySourceKey[]).map((src) => (
                <div
                  key={src}
                  className="p-3 rounded-md border border-[var(--border)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold truncate">{SOURCE_LABELS[src] ?? src}</div>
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
                      className="mt-1.5 h-8 text-xs"
                    >
                      <option value="review_first">Ask First (Recommended)</option>
                      <option value="auto">Apply Automatically</option>
                      <option value="manual">Manual Only</option>
                    </Select>
                  </div>
                  <div className="w-16 space-y-1 shrink-0">
                    <span className="text-[11px] text-[var(--muted-foreground)] block">Max/day</span>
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
                      className="h-8 text-xs font-mono tabular-nums"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Direct Job Platform Logins */}
      <PlatformConnectionsCard onUpdated={onRefreshData} />

      {/* 3. Alerts, Appearance & Backup */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-[var(--accent)]" />
              3. Notifications
            </CardTitle>
            <CardDescription>
              Choose which desktop alerts you want to see while AutoApply runs.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3.5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Desktop Alerts</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Turn all computer notifications on or off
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
                <div className="text-sm font-medium">Interview Invites &amp; Offers</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Alert right away when an employer replies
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
                <div className="text-sm font-medium">Questions Needing Your Help</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Alert when a CAPTCHA or custom form needs your input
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
                <div className="text-sm font-medium">Application Errors</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Alert if submitting an application fails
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
              4. Appearance &amp; Backup
            </CardTitle>
            <CardDescription>
              Switch theme, keep running in the background, or export your data.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Dark Mode</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Switch between light and dark colors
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

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium">Run in Background</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Keep checking for jobs from the system tray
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
                <div className="text-sm font-medium">Open When Computer Starts</div>
                <div className="text-xs text-[var(--muted-foreground)]">
                  Resume background job checks automatically after reboot
                </div>
              </div>
              <Switch
                aria-label="Toggle Launch at Login"
                checked={form.launchAtLogin}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, launchAtLogin: checked }))}
              />
            </div>

            <div className="pt-2 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[var(--muted-foreground)]">
                Save a copy of your profile, resumes, and jobs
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
            </div>

            {backupResultMsg && (
              <div className="text-xs rounded border border-[var(--border)] bg-[var(--secondary)]/50 px-3 py-2">
                {backupResultMsg}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Advanced Settings Disclosure */}
      <div className="pt-2 border-t border-[var(--border)]">
        <button
          type="button"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--foreground)] hover:text-[var(--accent)] transition-colors cursor-pointer py-2"
        >
          <SlidersHorizontal className="h-4 w-4" />
          <span>{showAdvanced ? 'Hide Advanced Settings' : 'Show Advanced Settings'}</span>
          {showAdvanced ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        <p className="text-xs text-[var(--muted-foreground)]">
          Optional fine-tuning for match cutoffs, rate limits, working hours, retries, and custom
          SMTP/IMAP email servers.
        </p>
      </div>

      {showAdvanced && (
        <div className="space-y-6">
          {/* Job Discovery Scheduler & Matching Cutoffs */}
          <Card>
            <CardHeader>
              <CardTitle>Match Cutoffs &amp; Discovery Schedule</CardTitle>
              <CardDescription>
                Minimum fit scores and how often AutoApply checks job sites for new roles.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">Automatic Background Job Checks</div>
                  <div className="text-xs text-[var(--muted-foreground)]">
                    Periodically pull new roles from connected job boards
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
                  <Label htmlFor="elig-thresh">Eligible Score Floor</Label>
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
                  <Label htmlFor="border-thresh">Needs Check Floor</Label>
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
                  <Label htmlFor="fast-poll">ATS Check (min)</Label>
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
                  <Label htmlFor="agg-poll">Job Feeds (min)</Label>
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
                  <Label htmlFor="browser-poll">Browser Boards (min)</Label>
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
                  <Label htmlFor="disc-keywords">Default Search Keywords</Label>
                  <Input
                    id="disc-keywords"
                    value={form.discoveryKeywords}
                    onChange={(e) => setForm((f) => ({ ...f, discoveryKeywords: e.target.value }))}
                    placeholder="Uses Profile target roles when empty"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pw-profile">Browser Session Folder</Label>
                  <Input
                    id="pw-profile"
                    value={form.playwrightProfileDir}
                    onChange={(e) => setForm((f) => ({ ...f, playwrightProfileDir: e.target.value }))}
                  />
                </div>
              </div>

              <div className="text-xs text-[var(--muted-foreground)] flex flex-wrap gap-4 pt-1">
                <span>
                  Adzuna Free API: {secrets.adzunaConfigured ? 'Configured' : 'Not set'}
                </span>
                <span>
                  Jooble Free API: {secrets.joobleConfigured ? 'Configured' : 'Not set'}
                </span>
              </div>
            </CardContent>
          </Card>

          {/* Timing, Working Hours & Rate Limits */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Card>
              <CardHeader>
                <CardTitle>Timing &amp; Working Hours</CardTitle>
                <CardDescription>
                  Human-paced delays between applications and optional daytime schedule.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Only Apply During Daytime Hours</div>
                    <div className="text-xs text-[var(--muted-foreground)]">
                      Pause automated submissions outside your chosen hours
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

                <div className="grid grid-cols-2 gap-3">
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
                    <Label htmlFor="work-start">Start Hour (0–23)</Label>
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
                    <Label htmlFor="work-end">End Hour (1–24)</Label>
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
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Rate Limits &amp; Local Storage</CardTitle>
                <CardDescription>
                  Safety caps on external requests and where your files live on disk.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium">Minimize to Tray on Close</div>
                    <div className="text-xs text-[var(--muted-foreground)]">
                      Hide window instead of quitting when closed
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
                    Encryption: <span className="font-mono">{secrets.encryptionBackend}</span>
                  </div>
                  <div className="truncate font-mono" title={stats?.dbPath}>
                    Database: {stats?.dbPath ?? './data/autoapply.db'}
                  </div>
                  <div className="truncate font-mono" title={stats?.logFilePath}>
                    Log File: {stats?.logFilePath ?? './data/logs/autoapply.log'}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Autopilot Tuning */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-[var(--accent)]" />
                Autopilot Queue &amp; Retries
              </CardTitle>
              <CardDescription>
                Worker concurrency, retry attempts, and minimum resume ATS score before sending.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ap-concurrency">Parallel Tasks (1–5)</Label>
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
                  <Label htmlFor="ap-poll">Check Every (sec)</Label>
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
                  <Label htmlFor="ap-backoff">Retry Wait (sec)</Label>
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
                  <Label htmlFor="ap-min-ats">Min Resume Score</Label>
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

          {/* Email Sending & Inbox Sync (SMTP / IMAP) */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Mail className="h-4 w-4" />
                  Email Sending &amp; Inbox Sync (SMTP / IMAP)
                </CardTitle>
                <CardDescription>
                  Optional email server settings for direct-email applications and non-Gmail inboxes.
                </CardDescription>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleTestSmtp()}
                  disabled={testingSmtp}
                >
                  {testingSmtp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Verify SMTP'}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleTestImap()}
                  disabled={testingImap}
                >
                  {testingImap ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Verify IMAP'}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-5">
              {(smtpTestMsg || imapTestMsg) && (
                <div className="space-y-2">
                  {smtpTestMsg && (
                    <div className="text-xs rounded border border-[var(--border)] bg-[var(--secondary)]/50 px-3 py-2">
                      SMTP: {smtpTestMsg}
                    </div>
                  )}
                  {imapTestMsg && (
                    <div className="text-xs rounded border border-[var(--border)] bg-[var(--secondary)]/50 px-3 py-2">
                      IMAP: {imapTestMsg}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="email-transport">Send Via</Label>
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
                    <option value="smtp">SMTP Server</option>
                    <option value="gmail_api">Gmail API (Google Sign-In)</option>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="smtp-host">SMTP Server</Label>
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
                    placeholder="Your Name <you@gmail.com>"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="smtp-pass">
                    SMTP App Password ({secrets.smtpPasswordConfigured ? 'Saved' : 'Not set'})
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="smtp-pass"
                      type="password"
                      value={smtpPasswordInput}
                      onChange={(e) => setSmtpPasswordInput(e.target.value)}
                      placeholder="Save SMTP password"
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
                    Gmail OAuth Token ({secrets.gmailTokenConfigured ? 'Saved' : 'Not set'})
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="gmail-token"
                      type="password"
                      value={gmailTokenInput}
                      onChange={(e) => setGmailTokenInput(e.target.value)}
                      placeholder="Save OAuth token"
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

              <div className="border-t border-[var(--border)] pt-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="flex items-center justify-between gap-3 p-3 rounded-md border border-[var(--border)]">
                    <div>
                      <div className="text-sm font-medium">Automatic Inbox Sync</div>
                      <div className="text-xs text-[var(--muted-foreground)]">
                        Check for recruiter emails in the background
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
                      <div className="text-sm font-medium">Auto-Confirm Interview Time Slots</div>
                      <div className="text-xs text-[var(--muted-foreground)]">
                        Off by default — drafts replies for your review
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
                    <Label htmlFor="inbox-poll-min">Sync Every (minutes)</Label>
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
                    <Label htmlFor="auto-ghost-days">Mark Ghosted After (days)</Label>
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
                    <Label htmlFor="imap-mailbox">Mailbox Folder</Label>
                    <Input
                      id="imap-mailbox"
                      value={form.imapMailbox}
                      onChange={(e) => setForm((f) => ({ ...f, imapMailbox: e.target.value }))}
                      placeholder="INBOX"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="imap-host">IMAP Server</Label>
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
                    <Label htmlFor="imap-secure">Use SSL/TLS</Label>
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
                      IMAP Password ({secrets.imapPasswordConfigured ? 'Saved' : 'Not set'})
                    </Label>
                    <div className="flex gap-2">
                      <Input
                        id="imap-pass"
                        type="password"
                        value={imapPasswordInput}
                        onChange={(e) => setImapPasswordInput(e.target.value)}
                        placeholder="Save IMAP password"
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
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
