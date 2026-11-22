import { useEffect, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Play,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AutoApplyPreflightStatus } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

interface AutoApplyPreflightModalProps {
  open: boolean;
  initialStatus?: AutoApplyPreflightStatus | null;
  onClose: () => void;
  onConfirmedAndStart: () => Promise<void>;
}

export function AutoApplyPreflightModal({
  open,
  initialStatus,
  onClose,
  onConfirmedAndStart,
}: AutoApplyPreflightModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<AutoApplyPreflightStatus | null>(initialStatus ?? null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [githubUrl, setGithubUrl] = useState('');
  const [workAuthorization, setWorkAuthorization] = useState('');
  const [sponsorshipNeeded, setSponsorshipNeeded] = useState<'no' | 'yes' | 'unsure'>('no');
  const [noticePeriod, setNoticePeriod] = useState('');
  const [expectedCtc, setExpectedCtc] = useState('');
  const [graduationYear, setGraduationYear] = useState('');
  const [relocation, setRelocation] = useState(true);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const applyValues = (st: AutoApplyPreflightStatus) => {
      setStatus(st);
      setFullName(st.values.fullName);
      setEmail(st.values.email);
      setPhone(st.values.phone);
      setLocation(st.values.location);
      setLinkedinUrl(st.values.linkedinUrl);
      setGithubUrl(st.values.githubUrl);
      setWorkAuthorization(
        st.values.workAuthorization || 'Authorized to work in India; open to remote roles worldwide'
      );
      setSponsorshipNeeded(st.values.sponsorshipNeeded === 'unsure' ? 'no' : st.values.sponsorshipNeeded);
      setNoticePeriod(st.values.noticePeriod || 'Immediate / Available now');
      setExpectedCtc(st.values.expectedCtc || 'Open / Market rate');
      setGraduationYear(st.values.graduationYear);
      setRelocation(st.values.relocation);
    };

    if (initialStatus) {
      applyValues(initialStatus);
    } else {
      setLoading(true);
      void ipcClient
        .invoke('apply:getPreflightStatus')
        .then(applyValues)
        .catch((err) => setError(err instanceof Error ? err.message : String(err)))
        .finally(() => setLoading(false));
    }
  }, [open, initialStatus]);

  if (!open) return null;

  const requiredChecks = [
    Boolean(fullName.trim().length >= 2),
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()),
    phone.replace(/\D/g, '').length >= 7,
    Boolean(location.trim().length >= 2),
    Boolean(workAuthorization.trim().length >= 3),
    Boolean(noticePeriod.trim().length >= 2),
    Boolean(expectedCtc.trim().length >= 2),
  ];
  const readyCount = requiredChecks.filter(Boolean).length;
  const allValid = readyCount === requiredChecks.length;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!allValid) {
      setError('Please complete all required fields so Auto-Apply can fill every application form.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await ipcClient.invoke('apply:savePreflightInfo', {
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        location: location.trim(),
        linkedinUrl: linkedinUrl.trim(),
        githubUrl: githubUrl.trim(),
        workAuthorization: workAuthorization.trim(),
        sponsorshipNeeded,
        noticePeriod: noticePeriod.trim(),
        expectedCtc: expectedCtc.trim(),
        graduationYear: graduationYear.trim(),
        relocation,
      });
      await onConfirmedAndStart();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="preflight-modal-title"
      data-testid="auto-apply-preflight-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 overflow-y-auto"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18 }}
        className="w-full max-w-2xl rounded-xl border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-xl overflow-hidden my-auto"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4.5 w-4.5 text-[var(--accent)]" />
            <div>
              <h2 id="preflight-modal-title" className="text-base font-semibold">
                Required Details for Autonomous Auto-Apply
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                Fill once — AutoApply uses these across every application form and screening question.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close auto-apply details"
            className="rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--muted-foreground)]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking your application profile...
            </div>
          ) : (
            <>
              {/* Readiness Summary Bar */}
              <div className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-4 py-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium inline-flex items-center gap-1.5">
                    {allValid ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : (
                      <AlertCircle className="h-4 w-4 text-amber-500" />
                    )}
                    {allValid
                      ? `All ${requiredChecks.length} required details ready for ${status?.eligibleJobsCount ?? 0} eligible job(s)`
                      : `${readyCount} of ${requiredChecks.length} required details filled`}
                  </span>
                  <span className="font-mono tabular-nums text-[var(--muted-foreground)]">
                    {Math.round((readyCount / requiredChecks.length) * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[var(--secondary)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                    style={{ width: `${Math.round((readyCount / requiredChecks.length) * 100)}%` }}
                  />
                </div>
              </div>

              {/* Contact & Identity */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Govind Tripathi"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Email Address <span className="text-red-500">*</span>
                  </label>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Phone Number <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Current City / Location <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Bengaluru, India"
                    required
                  />
                </div>
              </div>

              {/* Standard Screening Questions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1 border-t border-[var(--border)]">
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-xs font-medium">
                    Work Authorization <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={workAuthorization}
                    onChange={(e) => setWorkAuthorization(e.target.value)}
                    placeholder="Authorized to work in India; open to global remote roles"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Visa Sponsorship Needed? <span className="text-red-500">*</span>
                  </label>
                  <Select
                    value={sponsorshipNeeded}
                    onChange={(e) => setSponsorshipNeeded(e.target.value as 'no' | 'yes' | 'unsure')}
                  >
                    <option value="no">No sponsorship needed</option>
                    <option value="yes">Yes, will need sponsorship for relocation</option>
                    <option value="unsure">Depends on location</option>
                  </Select>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Notice Period / Earliest Start <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={noticePeriod}
                    onChange={(e) => setNoticePeriod(e.target.value)}
                    placeholder="Immediate / Available now"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">
                    Expected Compensation / Stipend <span className="text-red-500">*</span>
                  </label>
                  <Input
                    value={expectedCtc}
                    onChange={(e) => setExpectedCtc(e.target.value)}
                    placeholder="Open / Market rate"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">Graduation Year</label>
                  <Input
                    value={graduationYear}
                    onChange={(e) => setGraduationYear(e.target.value)}
                    placeholder="2027"
                  />
                </div>
              </div>

              {/* Links */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1 border-t border-[var(--border)]">
                <div className="space-y-1">
                  <label className="text-xs font-medium">LinkedIn Profile URL</label>
                  <Input
                    value={linkedinUrl}
                    onChange={(e) => setLinkedinUrl(e.target.value)}
                    placeholder="https://linkedin.com/in/your-handle"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">GitHub Profile URL</label>
                  <Input
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                    placeholder="https://github.com/your-username"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-[var(--muted-foreground)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={relocation}
                  onChange={(e) => setRelocation(e.target.checked)}
                  className="rounded border-[var(--border)]"
                />
                Open to relocation or remote opportunities worldwide
              </label>

              {error && (
                <div className="flex items-start gap-2 rounded-md border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[var(--border)]">
                <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="accent"
                  disabled={saving}
                  data-testid="preflight-confirm-start"
                >
                  {saving ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  Save &amp; Start Auto-Apply for All Jobs
                </Button>
              </div>
            </>
          )}
        </form>
      </motion.div>
    </div>
  );
}
