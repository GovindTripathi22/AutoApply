import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
  UserPlus,
  Zap,
} from 'lucide-react';
import type { AuthSessionResult, AuthUser } from '@autoapply/shared';
import { ipcClient, setAuthToken } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

type AuthMode = 'login' | 'register' | 'reset';

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

const REMEMBERED_ACCOUNT_KEY = 'aa_remembered_account';

function readRememberedAccount(): { email: string; fullName: string } {
  if (typeof window === 'undefined') return { email: '', fullName: '' };
  try {
    const raw = window.localStorage.getItem(REMEMBERED_ACCOUNT_KEY);
    if (!raw) return { email: '', fullName: '' };
    const parsed = JSON.parse(raw) as { email?: unknown; fullName?: unknown };
    return {
      email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
      fullName: typeof parsed.fullName === 'string' ? parsed.fullName.trim() : '',
    };
  } catch {
    return { email: '', fullName: '' };
  }
}

function saveRememberedAccount(email: string, fullName?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const prev = readRememberedAccount();
    window.localStorage.setItem(
      REMEMBERED_ACCOUNT_KEY,
      JSON.stringify({
        email: email.trim(),
        fullName: (fullName ?? prev.fullName).trim(),
      })
    );
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [initializing, setInitializing] = useState(true);
  const [hasUsers, setHasUsers] = useState(false);
  const [setupCodeRequired, setSetupCodeRequired] = useState(false);

  const [fullName, setFullName] = useState(() => readRememberedAccount().fullName);
  const [email, setEmail] = useState(() => readRememberedAccount().email);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [recoveryKeyInput, setRecoveryKeyInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One-time recovery key confirmation screen after signup or password reset
  const [pendingSession, setPendingSession] = useState<AuthSessionResult | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  );

  useEffect(() => {
    let active = true;
    void ipcClient
      .invoke('auth:getStatus')
      .then((status) => {
        if (!active) return;
        setHasUsers(status.hasUsers);
        setSetupCodeRequired(Boolean(status.setupCodeRequired));
        const remembered = readRememberedAccount();
        if (!status.hasUsers) {
          setMode('register');
          if (!remembered.fullName && status.suggestedName) setFullName(status.suggestedName);
          if (!remembered.email && status.suggestedEmail) setEmail(status.suggestedEmail);
        } else {
          setMode('login');
          if (!remembered.email && status.suggestedEmail) setEmail(status.suggestedEmail);
        }
      })
      .catch((err) => {
        if (!active) return;
        console.warn('Could not load auth status:', err);
        setMode('login');
      })
      .finally(() => {
        if (active) setInitializing(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleTheme = () => {
    const next = !isDark;
    setIsDark(next);
    document.documentElement.classList.toggle('dark', next);
  };

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
    setPassword('');
    setConfirmPassword('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }

    if (mode === 'register') {
      if (fullName.trim().length < 2) {
        setError('Please enter your full name.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (mode === 'reset') {
      if (!recoveryKeyInput.trim()) {
        setError('Please enter your recovery key.');
        return;
      }
      if (password.length < 8) {
        setError('New password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!password) {
      setError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'register') {
        if (setupCodeRequired && !setupCode.trim()) {
          setError('Please enter the owner setup code configured on the server.');
          setSubmitting(false);
          return;
        }
        const res = await ipcClient.invoke('auth:register', {
          fullName: fullName.trim(),
          email: trimmedEmail,
          password,
          ...(setupCode.trim() ? { setupCode: setupCode.trim() } : {}),
        });
        saveRememberedAccount(res.user.email, res.user.fullName);
        setAuthToken(res.token);
        if (res.recoveryKey) {
          setPendingSession(res);
        } else {
          onAuthenticated(res.user);
        }
      } else if (mode === 'login') {
        const res = await ipcClient.invoke('auth:login', {
          email: trimmedEmail,
          password,
        });
        saveRememberedAccount(res.user.email, res.user.fullName);
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        const res = await ipcClient.invoke('auth:resetPassword', {
          email: trimmedEmail,
          recoveryKey: recoveryKeyInput.trim(),
          newPassword: password,
        });
        saveRememberedAccount(res.user.email, res.user.fullName);
        setAuthToken(res.token);
        if (res.recoveryKey) {
          setPendingSession(res);
        } else {
          onAuthenticated(res.user);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyRecoveryKey = async () => {
    if (!pendingSession?.recoveryKey) return;
    try {
      await navigator.clipboard.writeText(pendingSession.recoveryKey);
      setCopiedKey(true);
      window.setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      // Fallback: ignore if clipboard API unavailable
    }
  };

  return (
    <div
      data-testid="auth-screen"
      className="min-h-screen flex flex-col bg-[var(--background)] text-[var(--foreground)] relative"
    >
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-[var(--accent)] text-[var(--accent-foreground)] flex items-center justify-center shadow-xs">
            <Zap className="h-4 w-4" />
          </div>
          <span className="font-semibold text-base tracking-tight">AutoApply</span>
        </div>

        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </div>

      <main className="flex-1 flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-[420px] space-y-5">
          {pendingSession && pendingSession.recoveryKey ? (
            <Card className="overflow-hidden shadow-sm">
              <div className="h-1 w-full google-aurora-bar" />
              <CardContent className="p-6 sm:p-7 space-y-5">
                <div className="space-y-2">
                  <div className="h-10 w-10 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <ShieldCheck className="h-5 w-5" />
                  </div>
                  <h1 className="text-xl font-bold tracking-tight">Save your recovery key</h1>
                  <p className="text-sm text-[var(--muted-foreground)] leading-relaxed">
                    Your account is ready. Store this offline recovery key safely — it is the only
                    way to reset your password if you forget it.
                  </p>
                </div>

                <div className="rounded-lg border border-[var(--border)] bg-[var(--secondary)]/60 p-3.5 space-y-2.5">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                    One-Time Recovery Key
                  </div>
                  <div
                    data-testid="recovery-key-value"
                    className="font-mono text-sm font-semibold tracking-wide break-all select-all text-[var(--foreground)]"
                  >
                    {pendingSession.recoveryKey}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleCopyRecoveryKey()}
                    className="w-full"
                  >
                    {copiedKey ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                        Copied to Clipboard
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy Recovery Key
                      </>
                    )}
                  </Button>
                </div>

                <Button
                  type="button"
                  variant="accent"
                  className="w-full"
                  data-testid="continue-after-auth"
                  onClick={() => onAuthenticated(pendingSession.user)}
                >
                  Continue to AutoApply
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Card className="overflow-hidden shadow-sm">
              <div className="h-1 w-full google-aurora-bar" />
              <CardContent className="p-6 sm:p-7 space-y-6">
                <div className="space-y-1.5">
                  <h1 className="text-xl font-bold tracking-tight">
                    {mode === 'login'
                      ? 'Welcome back'
                      : mode === 'register'
                        ? 'Create your AutoApply account'
                        : 'Reset your password'}
                  </h1>
                  <p className="text-sm text-[var(--muted-foreground)]">
                    {mode === 'login'
                      ? 'Sign in to access your universal resume, eligible jobs, and auto-apply workspace.'
                      : mode === 'register'
                        ? hasUsers
                          ? 'Set up a local account to keep your resume and applications private.'
                          : 'Set a local password once to protect your resume, applications, and saved jobs.'
                        : 'Enter your email and saved recovery key to set a new password.'}
                  </p>
                </div>

                {mode !== 'reset' && (
                  <div
                    className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--secondary)]"
                    role="tablist"
                    aria-label="Authentication mode"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'login'}
                      onClick={() => switchMode('login')}
                      className={cn(
                        'py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                        mode === 'login'
                          ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs font-semibold'
                          : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                      )}
                    >
                      Sign In
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'register'}
                      onClick={() => switchMode('register')}
                      className={cn(
                        'py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer',
                        mode === 'register'
                          ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs font-semibold'
                          : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                      )}
                    >
                      Create Account
                    </button>
                  </div>
                )}

                {initializing ? (
                  <div className="py-10 flex items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-[var(--muted-foreground)]" />
                  </div>
                ) : (
                  <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
                    {mode === 'register' && (
                      <div className="space-y-1.5">
                        <Label htmlFor="auth-full-name">Full Name</Label>
                        <Input
                          id="auth-full-name"
                          type="text"
                          autoComplete="name"
                          placeholder="Your full name"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          required
                        />
                      </div>
                    )}

                    {mode === 'register' && setupCodeRequired && (
                      <div className="space-y-1.5">
                        <Label htmlFor="auth-setup-code">Owner Setup Code</Label>
                        <Input
                          id="auth-setup-code"
                          type="password"
                          autoComplete="off"
                          placeholder="Enter server OWNER_SETUP_CODE"
                          value={setupCode}
                          onChange={(e) => setSetupCode(e.target.value)}
                          required
                        />
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <Label htmlFor="auth-email">Email Address</Label>
                      <Input
                        id="auth-email"
                        type="email"
                        autoComplete="email"
                        placeholder="you@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                      />
                    </div>

                    {mode === 'reset' && (
                      <div className="space-y-1.5">
                        <Label htmlFor="auth-recovery-key">Recovery Key</Label>
                        <Input
                          id="auth-recovery-key"
                          type="text"
                          placeholder="AA-XXXX-XXXX-XXXX-XXXX-XXXX"
                          value={recoveryKeyInput}
                          onChange={(e) => setRecoveryKeyInput(e.target.value)}
                          className="font-mono text-xs"
                          required
                        />
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="auth-password">
                          {mode === 'reset' ? 'New Password' : 'Password'}
                        </Label>
                        {mode === 'login' && (
                          <button
                            type="button"
                            onClick={() => switchMode('reset')}
                            className="text-xs text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <div className="relative">
                        <Input
                          id="auth-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                          placeholder={mode === 'login' ? 'Enter your password' : 'Minimum 8 characters'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="pr-10"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer p-1"
                        >
                          {showPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {(mode === 'register' || mode === 'reset') && (
                      <div className="space-y-1.5">
                        <Label htmlFor="auth-confirm-password">Confirm Password</Label>
                        <Input
                          id="auth-confirm-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          placeholder="Re-enter password"
                          value={confirmPassword}
                          onChange={(e) => setConfirmPassword(e.target.value)}
                          required
                        />
                      </div>
                    )}

                    {error && (
                      <div
                        role="alert"
                        className="rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300"
                      >
                        {error}
                      </div>
                    )}

                    <Button
                      type="submit"
                      variant="accent"
                      className="w-full"
                      disabled={submitting}
                      data-testid="auth-submit-btn"
                    >
                      {submitting ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : mode === 'login' ? (
                        <Lock className="h-4 w-4" />
                      ) : mode === 'register' ? (
                        <UserPlus className="h-4 w-4" />
                      ) : (
                        <KeyRound className="h-4 w-4" />
                      )}
                      {mode === 'login'
                        ? 'Sign In'
                        : mode === 'register'
                          ? 'Create Account'
                          : 'Reset Password'}
                    </Button>

                    {mode === 'reset' && (
                      <button
                        type="button"
                        onClick={() => switchMode('login')}
                        className="w-full text-center text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer pt-1"
                      >
                        Back to Sign In
                      </button>
                    )}
                  </form>
                )}
              </CardContent>
            </Card>
          )}

          <p className="text-center text-xs text-[var(--muted-foreground)]">
            Stored locally on your device · Passwords encrypted with salted scrypt
          </p>
        </div>
      </main>
    </div>
  );
}
