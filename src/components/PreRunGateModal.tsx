import { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  RefreshCw,
  Settings,
  Terminal,
  UserCheck,
  X,
} from 'lucide-react';
import type { GateCheck, GateCheckFixAction, PreRunGateResult } from '@autoapply/shared';
import { Button } from '@/components/ui/button';

interface PreRunGateModalProps {
  open: boolean;
  result: PreRunGateResult | null;
  rechecking?: boolean;
  onClose: () => void;
  onRecheck: () => Promise<void>;
  onFixAction: (action: GateCheckFixAction) => void;
}

const CHECK_LABELS: Record<GateCheck['id'], string> = {
  node_version: 'Node.js Runtime',
  sqlite_native: 'SQLite Database',
  migrations: 'Database Migrations',
  data_dir: 'Data Directory',
  chromium: 'Chromium Browser',
  preflight_profile: 'Candidate Profile',
  ai_provider: 'AI Provider',
  mail_transport: 'Email Transport (SMTP / Gmail)',
};

const CHROMIUM_INSTALL_CMD = 'npx playwright install chromium';

export function PreRunGateModal({
  open,
  result,
  rechecking = false,
  onClose,
  onRecheck,
  onFixAction,
}: PreRunGateModalProps) {
  const [copiedInstall, setCopiedInstall] = useState(false);

  if (!open || !result) return null;

  const failingChecks = result.checks.filter((c) => c.status === 'fail');
  const warningChecks = result.checks.filter((c) => c.status === 'warn');

  const handleCopyChromiumCommand = async () => {
    try {
      await navigator.clipboard.writeText(CHROMIUM_INSTALL_CMD);
      setCopiedInstall(true);
      setTimeout(() => setCopiedInstall(false), 2000);
    } catch {
      setCopiedInstall(false);
    }
  };

  const renderFixButton = (check: GateCheck) => {
    const action = check.fixAction;
    if (!action) return null;

    if (action.kind === 'install_chromium') {
      return (
        <div className="mt-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="accent"
              size="sm"
              data-testid="gate-fix-install-chromium"
              onClick={() => {
                void handleCopyChromiumCommand();
                onFixAction(action);
              }}
            >
              <Terminal className="h-3.5 w-3.5" />
              Install Chromium
            </Button>
            <button
              type="button"
              onClick={() => void handleCopyChromiumCommand()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-mono text-[var(--foreground)] hover:bg-[var(--secondary)] cursor-pointer"
            >
              {copiedInstall ? (
                <>
                  <Check className="h-3 w-3 text-emerald-500" />
                  Copied command
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 text-[var(--muted-foreground)]" />
                  {CHROMIUM_INSTALL_CMD}
                </>
              )}
            </button>
          </div>
        </div>
      );
    }

    if (action.kind === 'open_profile') {
      return (
        <div className="mt-2.5">
          <Button
            variant="accent"
            size="sm"
            data-testid="gate-fix-open-profile"
            onClick={() => onFixAction(action)}
          >
            <UserCheck className="h-3.5 w-3.5" />
            Complete Profile
          </Button>
        </div>
      );
    }

    return (
      <div className="mt-2.5">
        <Button
          variant="outline"
          size="sm"
          data-testid={`gate-fix-open-settings-${action.target ?? 'general'}`}
          onClick={() => onFixAction(action)}
        >
          <Settings className="h-3.5 w-3.5" />
          Open Settings
        </Button>
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="prerun-gate-title"
      data-testid="prerun-gate-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="aa-enter w-full max-w-xl max-h-[88vh] flex flex-col rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-xl overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[var(--border)]">
          <div>
            <h2
              id="prerun-gate-title"
              className="text-base font-semibold flex items-center gap-2 text-[var(--foreground)]"
            >
              <AlertCircle className="h-4 w-4 text-red-500 shrink-0" />
              Auto-Apply Readiness Check
            </h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-1">
              Fix the blocking item{failingChecks.length === 1 ? '' : 's'} below before starting. No jobs were queued or failed.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close readiness check modal"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {failingChecks.length > 0 && (
            <div className="space-y-3">
              <div className="text-xs font-semibold text-red-600 dark:text-red-400">
                Blocking Checks ({failingChecks.length})
              </div>
              {failingChecks.map((check) => (
                <div
                  key={check.id}
                  data-testid={`gate-check-${check.id}`}
                  className="rounded-lg border border-red-500/35 bg-[var(--background)] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--foreground)]">
                      {CHECK_LABELS[check.id]}
                    </span>
                    <span className="text-xs font-medium text-red-600 dark:text-red-400">
                      Blocked
                    </span>
                  </div>
                  <p className="text-xs text-[var(--muted-foreground)] mt-1 leading-relaxed">
                    {check.detail}
                  </p>
                  {check.id === 'preflight_profile' && result.missingProfileFields.length > 0 && (
                    <div
                      data-testid="gate-missing-profile-fields"
                      className="mt-2.5 text-xs text-[var(--foreground)]"
                    >
                      <span className="font-medium">Missing fields: </span>
                      <span>{result.missingProfileFields.join(' · ')}</span>
                    </div>
                  )}
                  {renderFixButton(check)}
                </div>
              ))}
            </div>
          )}

          {warningChecks.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                Non-Blocking Notices ({warningChecks.length})
              </div>
              {warningChecks.map((check) => (
                <div
                  key={check.id}
                  data-testid={`gate-check-${check.id}`}
                  className="rounded-lg border border-[var(--border)] bg-[var(--background)] p-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--foreground)] flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                      {CHECK_LABELS[check.id]}
                    </span>
                    <span className="text-xs text-amber-600 dark:text-amber-400">Optional</span>
                  </div>
                  <p className="text-xs text-[var(--muted-foreground)] mt-1 leading-relaxed">
                    {check.detail}
                  </p>
                  {renderFixButton(check)}
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-[var(--border)]">
            <div className="text-xs text-[var(--muted-foreground)] flex flex-wrap items-center gap-x-2 gap-y-1">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
              <span>
                Passed:{' '}
                {result.checks
                  .filter((c) => c.status === 'pass')
                  .map((c) => CHECK_LABELS[c.id])
                  .join(' · ') || 'None'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 px-6 py-3.5 border-t border-[var(--border)] bg-[var(--background)]">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={rechecking}
            onClick={() => void onRecheck()}
            data-testid="gate-recheck-button"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? 'animate-spin' : ''}`} />
            {rechecking ? 'Re-checking...' : 'Re-check & Start'}
          </Button>
        </div>
      </div>
    </div>
  );
}
