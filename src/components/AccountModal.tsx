import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  LogOut,
  Shield,
  ShieldCheck,
  User as UserIcon,
  X,
} from 'lucide-react';
import type { AuthUser } from '@autoapply/shared';
import { ipcClient, setAuthToken } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface AccountModalProps {
  open: boolean;
  user: AuthUser;
  onClose: () => void;
  onUserUpdated: (user: AuthUser) => void;
  onSignedOut: () => void;
  onExportCsv: () => Promise<void>;
  onOpenAdmin?: () => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function AccountModal({
  open,
  user,
  onClose,
  onUserUpdated,
  onSignedOut,
  onExportCsv,
  onOpenAdmin,
  onToast,
}: AccountModalProps) {
  const [fullName, setFullName] = useState(user.fullName);
  const [savingName, setSavingName] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPw, setChangingPw] = useState(false);
  const [newRecoveryKey, setNewRecoveryKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFullName(user.fullName);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setNewRecoveryKey(null);
    setError(null);
  }, [open, user.fullName]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fullName.trim().length < 2) {
      setError('Display name must be at least 2 characters.');
      return;
    }
    setSavingName(true);
    setError(null);
    try {
      const res = await ipcClient.invoke('auth:updateAccount', { fullName: fullName.trim() });
      onUserUpdated(res.user);
      onToast('Account name updated.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update display name.');
    } finally {
      setSavingName(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }
    setChangingPw(true);
    try {
      const res = await ipcClient.invoke('auth:changePassword', {
        currentPassword,
        newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setNewRecoveryKey(res.recoveryKey);
      onToast('Password updated. Save your new recovery key.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change password.');
    } finally {
      setChangingPw(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await ipcClient.invoke('auth:logout', {});
    } catch {
      // Clear local session even if server already expired it
    } finally {
      setAuthToken(null);
      setSigningOut(false);
      onClose();
      onSignedOut();
    }
  };

  const handleCopyKey = async () => {
    if (!newRecoveryKey) return;
    try {
      await navigator.clipboard.writeText(newRecoveryKey);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Account and Security"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] flex items-center justify-center font-semibold text-xs shrink-0">
              {user.fullName
                .split(/\s+/)
                .map((p) => p[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate">{user.fullName}</h2>
              <p className="text-xs text-[var(--muted-foreground)] truncate">{user.email}</p>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close account modal">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted-foreground)] rounded-lg bg-[var(--secondary)]/50 px-3 py-2.5">
            <span className="inline-flex items-center gap-1.5">
              <Shield className="h-3.5 w-3.5 text-emerald-500" />
              Role: <strong className="text-[var(--foreground)] capitalize">{user.role}</strong>
              {user.loginId && (
                <span className="font-mono text-[11px] text-[var(--muted-foreground)] ml-1">
                  ({user.loginId})
                </span>
              )}
            </span>
            {user.lastLoginAt && (
              <span>Last login: {new Date(user.lastLoginAt).toLocaleDateString()}</span>
            )}
          </div>

          {user.isAdmin === true && onOpenAdmin && (
            <div
              data-testid="account-admin-section"
              className="rounded-lg border border-[var(--accent)]/35 bg-[var(--accent)]/5 p-3 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--foreground)]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                  Admin Console
                </div>
                <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                  View all users, Login IDs, active status, applications &amp; live agent browser preview
                </p>
              </div>
              <Button
                type="button"
                variant="accent"
                size="sm"
                data-testid="account-open-admin-btn"
                onClick={() => {
                  onClose();
                  onOpenAdmin();
                }}
                className="whitespace-nowrap shrink-0"
              >
                Open Admin
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          )}

          <form onSubmit={(e) => void handleSaveName(e)} className="space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <UserIcon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              Display Name
            </div>
            <div className="flex items-center gap-2">
              <Input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                aria-label="Display name"
                className="h-9 text-xs"
              />
              <Button type="submit" variant="outline" size="sm" disabled={savingName}>
                {savingName ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save'}
              </Button>
            </div>
          </form>

          <form
            onSubmit={(e) => void handleChangePassword(e)}
            className="space-y-2.5 pt-4 border-t border-[var(--border)]"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <KeyRound className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
              Change Password
            </div>
            <div className="space-y-2">
              <div>
                <Label htmlFor="acct-cur-pw" className="sr-only">
                  Current password
                </Label>
                <Input
                  id="acct-cur-pw"
                  type="password"
                  placeholder="Current password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  type="password"
                  placeholder="New password (8+ chars)"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
                <Input
                  type="password"
                  placeholder="Confirm new password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  className="h-9 text-xs"
                  required
                />
              </div>
              <Button type="submit" variant="outline" size="sm" disabled={changingPw}>
                {changingPw ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Update Password'}
              </Button>
            </div>
          </form>

          {newRecoveryKey && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 space-y-2">
              <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                New Recovery Key (save this safely)
              </div>
              <div className="font-mono text-xs break-all select-all">{newRecoveryKey}</div>
              <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyKey()}>
                {copiedKey ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy Recovery Key
                  </>
                )}
              </Button>
            </div>
          )}

          <div className="pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void onExportCsv()}
            >
              <Download className="h-3.5 w-3.5" />
              Export Applications CSV
            </Button>

            <Button
              type="button"
              variant="destructive"
              size="sm"
              data-testid="account-signout-btn"
              onClick={() => void handleSignOut()}
              disabled={signingOut}
            >
              {signingOut ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              Sign Out
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
