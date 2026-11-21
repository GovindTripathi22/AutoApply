import { useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  ShieldCheck,
  UserCheck,
  X,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import type {
  AppSettings,
  LlmProviderId,
  LlmTestConnectionResult,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

interface OnboardingWizardProps {
  open: boolean;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onOpenResumeImport?: () => void;
  onClose: () => void;
}

const STEPS = [
  { id: 0, title: 'Private Workspace' },
  { id: 1, title: 'Free AI Setup' },
  { id: 2, title: 'Your Profile & Jobs' },
  { id: 3, title: 'Safety Guardrails' },
];

export function OnboardingWizard({
  open,
  settings,
  onUpdateSettings,
  onOpenResumeImport,
  onClose,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<number>(settings.onboardingStep || 0);
  const [provider, setProvider] = useState<LlmProviderId>(settings.activeProvider);
  const [ollamaUrl, setOllamaUrl] = useState(settings.ollamaBaseUrl);
  const [ollamaModel, setOllamaModel] = useState(settings.ollamaChatModel);
  const [runInBg, setRunInBg] = useState(settings.runInBackgroundTray);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LlmTestConnectionResult | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleTestProvider = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await onUpdateSettings({
        activeProvider: provider,
        ollamaBaseUrl: ollamaUrl,
        ollamaChatModel: ollamaModel,
      });
      const res = await ipcClient.invoke('llm:testConnection', {
        provider,
        ollamaBaseUrl: provider === 'ollama' ? ollamaUrl : undefined,
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        provider,
        ok: false,
        latencyMs: 0,
        model: provider === 'ollama' ? ollamaModel : settings.geminiModel,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleComplete = async () => {
    setSaving(true);
    try {
      await onUpdateSettings({
        activeProvider: provider,
        ollamaBaseUrl: ollamaUrl,
        ollamaChatModel: ollamaModel,
        runInBackgroundTray: runInBg,
        onboardingCompleted: true,
        onboardingStep: 3,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    setSaving(true);
    try {
      await onUpdateSettings({
        onboardingCompleted: true,
        onboardingStep: step,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-2xl rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-lg">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <div>
            <h2 id="onboarding-title" className="text-lg font-semibold">
              AutoApply First-Run Setup
            </h2>
            <p className="text-xs text-[var(--muted-foreground)] font-mono tabular-nums mt-0.5">
              Step {step + 1} of {STEPS.length} · {STEPS[step]?.title}
            </p>
          </div>
          <button
            type="button"
            onClick={handleSkip}
            aria-label="Skip setup wizard"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-6 pt-4">
          <div className="grid grid-cols-4 gap-2">
            {STEPS.map((s) => (
              <div
                key={s.id}
                className={cn(
                  'h-1.5 rounded-sm transition-colors',
                  s.id <= step ? 'bg-[var(--accent)]' : 'bg-[var(--secondary)]'
                )}
              />
            ))}
          </div>
        </div>

        <div className="p-6 min-h-[270px]">
          {step === 0 && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <ShieldCheck className="h-5 w-5 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-base font-semibold">100% Free &amp; Stored on Your Device</h3>
                  <p className="text-sm text-[var(--muted-foreground)] mt-1 leading-relaxed">
                    AutoApply saves your profile, job matches, tailored resumes, and application
                    history privately on your computer. Nothing is ever uploaded or shared without
                    your action.
                  </p>
                </div>
              </div>
              <div className="border border-[var(--border)] rounded-md p-4 bg-[var(--background)] space-y-2 text-sm">
                <div className="font-medium">How AutoApply Protects You</div>
                <ul className="space-y-1.5 text-[var(--muted-foreground)] text-xs">
                  <li>Never invents fake skills, companies, degrees, or dates.</li>
                  <li>Filters out scam posts, unpaid fees, and roles you are not eligible for.</li>
                  <li>Asks for your approval by default before sending any application.</li>
                </ul>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <Cpu className="h-5 w-5 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-base font-semibold">Select Default LLM Provider</h3>
                  <p className="text-sm text-[var(--muted-foreground)] mt-0.5">
                    Ollama runs locally for free. You can also test Gemini or Groq free tiers.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {(['ollama', 'gemini', 'groq'] as LlmProviderId[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setProvider(id);
                      setTestResult(null);
                    }}
                    className={cn(
                      'px-3 py-2.5 rounded-md border text-left text-sm transition-colors cursor-pointer',
                      provider === id
                        ? 'border-[var(--accent)] bg-[var(--secondary)] font-semibold'
                        : 'border-[var(--border)] hover:bg-[var(--secondary)]/50'
                    )}
                  >
                    <div className="capitalize">{id}</div>
                    <div className="text-xs text-[var(--muted-foreground)] font-normal mt-0.5">
                      {id === 'ollama' ? 'Local daemon' : 'Free cloud tier'}
                    </div>
                  </button>
                ))}
              </div>

              {provider === 'ollama' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-ollama-url">Ollama Base URL</Label>
                    <Input
                      id="wizard-ollama-url"
                      value={ollamaUrl}
                      onChange={(e) => setOllamaUrl(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-ollama-model">Chat Model</Label>
                    <Input
                      id="wizard-ollama-model"
                      value={ollamaModel}
                      onChange={(e) => setOllamaModel(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center gap-3 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleTestProvider}
                  disabled={testing}
                >
                  {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Test Connection
                </Button>
                {testResult && (
                  <div
                    className={cn(
                      'flex items-center gap-1.5 text-xs',
                      testResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                    )}
                  >
                    {testResult.ok ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0" />
                    )}
                    <span className="truncate max-w-md">{testResult.message}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <UserCheck className="h-5 w-5 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-base font-semibold">Add Your Profile &amp; Preferences</h3>
                  <p className="text-sm text-[var(--muted-foreground)] mt-1 leading-relaxed">
                    Next, add your resume, target roles, location, and salary floor in My Profile.
                    AutoApply uses your exact profile and projects to find genuine eligible jobs and
                    tailor your applications.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="border border-[var(--border)] rounded-md p-3.5 bg-[var(--background)]">
                  <div className="font-semibold text-[var(--foreground)]">My Profile</div>
                  <div className="text-[var(--muted-foreground)] mt-1">
                    Import your resume and set target roles, work mode, and salary expectations.
                  </div>
                </div>
                <div className="border border-[var(--border)] rounded-md p-3.5 bg-[var(--background)]">
                  <div className="font-semibold text-[var(--foreground)]">My Projects</div>
                  <div className="text-[var(--muted-foreground)] mt-1">
                    Add GitHub repos or projects so AutoApply highlights your best work per role.
                  </div>
                </div>
              </div>
              {onOpenResumeImport && (
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void onUpdateSettings({ onboardingCompleted: true, onboardingStep: 2 }).then(
                        () => {
                          onClose();
                          onOpenResumeImport();
                        }
                      );
                    }}
                  >
                    Upload Resume Now (Auto-Detect Profile)
                  </Button>
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <h3 className="text-base font-semibold">Background Tray &amp; Safety Guardrails</h3>
              <div className="flex items-center justify-between border border-[var(--border)] rounded-md p-4">
                <div>
                  <div className="text-sm font-medium">Run in Background (System Tray)</div>
                  <div className="text-xs text-[var(--muted-foreground)] mt-0.5">
                    Keep AutoApply active in the OS tray when closing the main window.
                  </div>
                </div>
                <Switch
                  aria-label="Run in Background System Tray"
                  checked={runInBg}
                  onCheckedChange={setRunInBg}
                />
              </div>
              <div className="border border-[var(--border)] rounded-md p-4 bg-[var(--background)] text-xs text-[var(--muted-foreground)] space-y-1">
                <div className="font-medium text-[var(--foreground)]">
                  Rate Limiter &amp; Audit Defaults
                </div>
                <div>
                  Max external actions: <span className="font-mono tabular-nums">{settings.maxExternalActionsPerMinute}/min</span>{' '}
                  · <span className="font-mono tabular-nums">{settings.maxExternalActionsPerDay}/day</span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-6 py-4 border-t border-[var(--border)] bg-[var(--background)] rounded-b-lg">
          <Button variant="ghost" size="sm" onClick={handleSkip} disabled={saving}>
            Skip Setup
          </Button>
          <div className="flex items-center gap-2">
            {step > 0 && (
              <Button variant="outline" size="sm" onClick={() => setStep((s) => s - 1)}>
                <ChevronLeft className="h-4 w-4" />
                Back
              </Button>
            )}
            {step < STEPS.length - 1 ? (
              <Button variant="accent" size="sm" onClick={() => setStep((s) => s + 1)}>
                Next
                <ChevronRight className="h-4 w-4" />
              </Button>
            ) : (
              <Button variant="accent" size="sm" onClick={handleComplete} disabled={saving}>
                Complete Setup
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
