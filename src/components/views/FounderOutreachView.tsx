import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  Linkedin,
  Loader2,
  LogOut,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  SkipForward,
  UserSearch,
  X,
} from 'lucide-react';
import {
  buildContactDiscoveryLinks,
  buildGmailComposeUrl,
  buildMailtoUrl,
  buildPersonaOutreachDraft,
  formatRelativePostedTime,
  gradeColdOutreachEmail,
  sanitizeExternalHref,
  type CandidateProfile,
  type FounderOutreachRecord,
  type OutreachChannel,
  type OutreachPersona,
  type ProjectRecord,
  type SkillRecord,
  type SlmDraftTone,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import {
  getCurrentWorkspaceUser,
  getWorkspaceAccessToken,
  initWorkspaceAuth,
  signInWithGoogleWorkspace,
  signOutWorkspace,
} from '@/lib/googleWorkspaceAuth';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { OutreachSequencesPanel } from '@/components/OutreachSequencesPanel';
import { cn } from '@/lib/utils';

type OutreachFilter = 'all' | 'yc' | 'email_available' | 'sent';

const PERSONA_OPTIONS: Array<{ id: OutreachPersona; label: string; hint: string }> = [
  { id: 'founder', label: 'Founder / CTO', hint: 'Short, punchy builder-to-builder note' },
  { id: 'hr_recruiter', label: 'HR / Recruiter', hint: 'Clear role fit, stack & availability' },
  { id: 'hiring_manager', label: 'Hiring Manager', hint: 'Technical project proof & code walkthrough' },
  { id: 'followup', label: '4-Day Follow-Up', hint: 'Polite 3-line bump for busy inboxes' },
];

export function FounderOutreachView({
  initialOutreachId,
  onRefreshStats,
}: {
  initialOutreachId?: number | null;
  onRefreshStats: () => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<'sequences' | 'drafts'>(
    initialOutreachId ? 'drafts' : 'sequences'
  );
  const [items, setItems] = useState<FounderOutreachRecord[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(initialOutreachId ?? null);
  const [filter, setFilter] = useState<OutreachFilter>('all');
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState<OutreachChannel>('email');
  const [persona, setPersona] = useState<OutreachPersona>('founder');

  const [candidateProfile, setCandidateProfile] = useState<CandidateProfile | null>(null);
  const [candidateSkills, setCandidateSkills] = useState<SkillRecord[]>([]);
  const [candidateProjects, setCandidateProjects] = useState<ProjectRecord[]>([]);

  const [loading, setLoading] = useState(true);
  const [discovering, setDiscovering] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [draftingSlm, setDraftingSlm] = useState(false);
  const [slmTone, setSlmTone] = useState<SlmDraftTone>('concise');
  const [slmEngineNote, setSlmEngineNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [customNote, setCustomNote] = useState('');

  // Google Workspace Gmail OAuth state (in-memory access token only)
  const [gmailUserEmail, setGmailUserEmail] = useState<string | null>(
    () => (getWorkspaceAccessToken() ? getCurrentWorkspaceUser()?.email ?? null : null)
  );
  const [signingInGoogle, setSigningInGoogle] = useState(false);

  // Mandatory send-email confirmation modal state
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);

  // Custom startup founder modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [creatingCustom, setCreatingCustom] = useState(false);
  const [newCompany, setNewCompany] = useState('');
  const [newRoleTitle, setNewRoleTitle] = useState('');
  const [newYcBatch, setNewYcBatch] = useState('');
  const [newLocation, setNewLocation] = useState('Remote');
  const [newFounderName, setNewFounderName] = useState('');
  const [newFounderEmail, setNewFounderEmail] = useState('');
  const [newFounderLinkedin, setNewFounderLinkedin] = useState('');
  const [newJobUrl, setNewJobUrl] = useState('');
  const [newContext, setNewContext] = useState('');

  // Editable draft fields synced to selected item
  const [founderName, setFounderName] = useState('');
  const [founderEmail, setFounderEmail] = useState('');
  const [founderLinkedinUrl, setFounderLinkedinUrl] = useState('');
  const [linkedinNote, setLinkedinNote] = useState('');
  const [linkedinMessage, setLinkedinMessage] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');

  useEffect(() => {
    const unsub = initWorkspaceAuth(
      (user) => setGmailUserEmail(user.email ?? 'Connected Google Account'),
      () => setGmailUserEmail(null)
    );
    return unsub;
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all([
      ipcClient.invoke('profile:get'),
      ipcClient.invoke('skills:list'),
      ipcClient.invoke('projects:list'),
    ]).then(([profRes, skillsRes, projRes]) => {
      if (!active) return;
      setCandidateProfile(profRes);
      setCandidateSkills(skillsRes.skills);
      setCandidateProjects(projRes.projects);
    }).catch(() => {
      // Ignore optional profile preload errors
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (initialOutreachId) {
      setSelectedId(initialOutreachId);
      setActiveTab('drafts');
    }
  }, [initialOutreachId]);

  const loadList = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('outreach:list', {
        filter,
        search: search.trim() || undefined,
        limit: 100,
      });
      setItems(res.items);
      if (res.items.length > 0) {
        setSelectedId((prev) =>
          prev && res.items.some((i) => i.id === prev) ? prev : res.items[0].id
        );
      } else {
        setSelectedId(null);
      }
    } finally {
      setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const selected = useMemo(
    () => items.find((i) => i.id === selectedId) ?? null,
    [items, selectedId]
  );

  useEffect(() => {
    if (!selected) return;
    setPersona('founder');
    setFounderName(selected.founderName);
    setFounderEmail(selected.founderEmail);
    setFounderLinkedinUrl(selected.founderLinkedinUrl);
    setLinkedinNote(selected.linkedinConnectionNote);
    setLinkedinMessage(selected.linkedinMessage);
    setEmailSubject(selected.emailSubject);
    setEmailBody(selected.emailBody);
  }, [selected]);

  const handleApplyPersona = (nextPersona: OutreachPersona) => {
    setPersona(nextPersona);
    if (!selected) return;

    const topProject =
      candidateProjects.find((p) => p.featured) ?? candidateProjects[0] ?? null;
    const edu = candidateProfile?.education?.[0];
    const eduLine = edu
      ? [edu.degree, edu.field, edu.endDate ? `Class of ${edu.endDate}` : '']
          .filter(Boolean)
          .join(' · ')
      : candidateProfile?.headline || 'Software Engineer';

    const topSkills = candidateSkills
      .slice(0, 5)
      .map((s) => s.name)
      .join(', ');

    const draft = buildPersonaOutreachDraft({
      persona: nextPersona,
      company: selected.company,
      ycBatch: selected.ycBatch,
      roleTitle: selected.roleTitle,
      recipientName: founderName.trim() || selected.founderName,
      candidateName: candidateProfile?.fullName || 'Candidate',
      eduLine,
      topSkills,
      topProjectTitle: topProject?.title,
      topProjectSummary: topProject?.oneLineSummary,
      topProjectMetric: topProject?.metricsImpact?.[0],
      email: candidateProfile?.email,
      phone: candidateProfile?.phone,
      githubUrl: candidateProfile?.githubUrl,
      linkedinUrl: candidateProfile?.linkedinUrl,
      customNote: customNote.trim() || undefined,
    });

    setEmailSubject(draft.emailSubject);
    setEmailBody(draft.emailBody);
    setLinkedinNote(draft.linkedinConnectionNote);
    setLinkedinMessage(draft.linkedinMessage);
    const label = PERSONA_OPTIONS.find((p) => p.id === nextPersona)?.label ?? nextPersona;
    setNotice(`Switched outreach playbook to ${label} for ${selected.company}.`);
  };

  const emailQuality = useMemo(() => {
    if (!selected) return null;
    return gradeColdOutreachEmail({
      subject: emailSubject,
      body: emailBody,
      company: selected.company,
      roleTitle: selected.roleTitle,
    });
  }, [selected, emailSubject, emailBody]);

  const contactLinks = useMemo(() => {
    if (!selected) return null;
    return buildContactDiscoveryLinks({
      company: selected.company,
      jobUrl: selected.jobUrl,
    });
  }, [selected]);

  const gmailComposeUrl = useMemo(
    () =>
      buildGmailComposeUrl({
        to: founderEmail,
        subject: emailSubject,
        body: emailBody,
      }),
    [founderEmail, emailSubject, emailBody]
  );

  const mailtoUrl = useMemo(
    () =>
      buildMailtoUrl({
        to: founderEmail,
        subject: emailSubject,
        body: emailBody,
      }),
    [founderEmail, emailSubject, emailBody]
  );

  const handleSignInGmail = async () => {
    setSigningInGoogle(true);
    setNotice(null);
    try {
      const res = await signInWithGoogleWorkspace();
      if (res) {
        setGmailUserEmail(res.user.email ?? 'Connected Google Account');
        setNotice(`Connected Gmail (${res.user.email ?? 'Workspace'}). You can now send founder emails directly after confirmation.`);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSigningInGoogle(false);
    }
  };

  const handleSignOutGmail = async () => {
    await signOutWorkspace();
    setGmailUserEmail(null);
    setNotice('Signed out of Google Workspace Gmail.');
  };

  const handleDiscoverFounders = async (fetchLive = true) => {
    setDiscovering(true);
    setNotice(null);
    try {
      const res = await ipcClient.invoke('outreach:discoverFounders', {
        fetchLive,
        limit: 30,
      });
      setNotice(res.message);
      await loadList();
      await onRefreshStats();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setDiscovering(false);
    }
  };

  const handleCreateCustom = async () => {
    if (!newCompany.trim() || !newRoleTitle.trim()) return;
    setCreatingCustom(true);
    setNotice(null);
    try {
      const created = await ipcClient.invoke('outreach:createCustom', {
        company: newCompany.trim(),
        roleTitle: newRoleTitle.trim(),
        ycBatch: newYcBatch.trim() || undefined,
        location: newLocation.trim() || 'Remote',
        founderName: newFounderName.trim() || undefined,
        founderEmail: newFounderEmail.trim() || undefined,
        founderLinkedinUrl: newFounderLinkedin.trim() || undefined,
        jobUrl: newJobUrl.trim() || undefined,
        companyContext: newContext.trim() || undefined,
      });
      setNewCompany('');
      setNewRoleTitle('');
      setNewYcBatch('');
      setNewLocation('Remote');
      setNewFounderName('');
      setNewFounderEmail('');
      setNewFounderLinkedin('');
      setNewJobUrl('');
      setNewContext('');
      setAddModalOpen(false);
      setFilter('all');
      setSearch('');
      setSelectedId(created.id);
      setNotice(`Generated tailored LinkedIn & Email outreach for ${created.company} (${created.roleTitle}).`);
      await loadList();
      await onRefreshStats();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingCustom(false);
    }
  };

  const handleSaveDraft = async () => {
    if (!selected) return;
    setSaving(true);
    setNotice(null);
    try {
      await ipcClient.invoke('outreach:updateDraft', {
        outreachId: selected.id,
        founderName,
        founderEmail,
        founderLinkedinUrl,
        linkedinConnectionNote: linkedinNote,
        linkedinMessage,
        emailSubject,
        emailBody,
      });
      setNotice('Outreach draft saved.');
      await loadList();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRegenerate = async () => {
    if (!selected) return;
    setRegenerating(true);
    setNotice(null);
    try {
      const updated = await ipcClient.invoke('outreach:regenerateMessage', {
        outreachId: selected.id,
        customNote: customNote.trim() || undefined,
      });
      setLinkedinNote(updated.linkedinConnectionNote);
      setLinkedinMessage(updated.linkedinMessage);
      setEmailSubject(updated.emailSubject);
      setEmailBody(updated.emailBody);
      setNotice(`Tailored outreach refreshed for ${updated.company} (${updated.roleTitle}).`);
      await loadList();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setRegenerating(false);
    }
  };

  const handleDraftWithSlm = async () => {
    if (!selected) return;
    setDraftingSlm(true);
    setNotice(null);
    try {
      const task = channel === 'linkedin' ? 'founder_linkedin' : 'founder_email';
      const draft = await ipcClient.invoke('slm:draftEmail', {
        task,
        company: selected.company,
        roleTitle: selected.roleTitle,
        recipientName: founderName.trim() || selected.founderName,
        tone: slmTone,
        context: `${selected.ycBatch ? `${selected.ycBatch} startup. ` : ''}Location: ${selected.location}. Source: ${selected.verifiedSource}.`,
        customAngle: customNote.trim() || undefined,
      });

      const nextLinkedinNote = channel === 'linkedin' && draft.linkedinNote ? draft.linkedinNote : linkedinNote;
      const nextLinkedinMessage = channel === 'linkedin' ? draft.body : linkedinMessage;
      const nextEmailSubject = channel === 'email' ? draft.subject : emailSubject;
      const nextEmailBody = channel === 'email' ? draft.body : emailBody;

      setLinkedinNote(nextLinkedinNote);
      setLinkedinMessage(nextLinkedinMessage);
      setEmailSubject(nextEmailSubject);
      setEmailBody(nextEmailBody);
      setSlmEngineNote(`${draft.engineUsed} · ${draft.latencyMs}ms`);

      await ipcClient.invoke('outreach:updateDraft', {
        outreachId: selected.id,
        linkedinConnectionNote: nextLinkedinNote,
        linkedinMessage: nextLinkedinMessage,
        emailSubject: nextEmailSubject,
        emailBody: nextEmailBody,
      });

      setNotice(
        `Drafted ${slmTone} ${channel === 'linkedin' ? 'LinkedIn message' : 'founder email'} for ${selected.company} using ${draft.engineUsed}.`
      );
      await loadList();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setDraftingSlm(false);
    }
  };

  const handleCopy = async (field: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1800);
    if (selected && selected.status === 'draft') {
      await ipcClient.invoke('outreach:markAction', {
        outreachId: selected.id,
        action: 'copied',
        channel,
      });
      await loadList();
    }
  };

  const handleOpenedLinkedin = async () => {
    if (!selected) return;
    await ipcClient.invoke('outreach:markAction', {
      outreachId: selected.id,
      action: 'opened_linkedin',
      channel: 'linkedin',
    });
    await loadList();
    await onRefreshStats();
  };

  const handleConfirmSendEmail = async () => {
    if (!selected) return;
    setSendingEmail(true);
    setNotice(null);
    try {
      const token = getWorkspaceAccessToken() ?? undefined;
      const res = await ipcClient.invoke('outreach:sendEmail', {
        outreachId: selected.id,
        toEmail: founderEmail.trim() || undefined,
        subject: emailSubject,
        body: emailBody,
        accessToken: token,
      });
      setConfirmSendOpen(false);
      setNotice(`Email sent to ${res.item.founderEmail} via ${res.transportUsed}.`);
      await loadList();
      await onRefreshStats();
    } catch (err) {
      setConfirmSendOpen(false);
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingEmail(false);
    }
  };

  const handleSkip = async () => {
    if (!selected) return;
    await ipcClient.invoke('outreach:markAction', {
      outreachId: selected.id,
      action: 'skipped',
    });
    await loadList();
  };

  const filters: Array<{ id: OutreachFilter; label: string }> = [
    { id: 'all', label: 'All Hiring Startups' },
    { id: 'yc', label: 'YC Startups' },
    { id: 'email_available', label: 'Email Listed' },
    { id: 'sent', label: 'Contacted' },
  ];

  const hasGmailToken = Boolean(getWorkspaceAccessToken());

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Founder &amp; HR Direct Mailing</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Reach founders, CTOs, technical recruiters, and hiring managers directly with crisp,
            quantified cold emails and LinkedIn messages grounded in your real projects.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-[var(--secondary)] rounded-md">
            <button
              type="button"
              onClick={() => setActiveTab('sequences')}
              data-testid="outreach-tab-sequences"
              className={cn(
                'px-3 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                activeTab === 'sequences'
                  ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              )}
            >
              Outreach Sequences
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('drafts')}
              data-testid="outreach-tab-drafts"
              className={cn(
                'px-3 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                activeTab === 'drafts'
                  ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              )}
            >
              Founder Drafts
            </button>
          </div>
          {activeTab === 'drafts' && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setAddModalOpen(true)}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Startup
              </Button>
              <Button
                variant="accent"
                size="sm"
                onClick={() => void handleDiscoverFounders(true)}
                disabled={discovering}
              >
                {discovering ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                Find Hiring Startup Founders
              </Button>
            </>
          )}
        </div>
      </div>

      {activeTab === 'sequences' ? (
        <OutreachSequencesPanel onRefreshStats={onRefreshStats} />
      ) : (
      <>
      {notice && (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] px-4 py-2.5 text-xs text-[var(--foreground)] flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer shrink-0"
            onClick={() => setNotice(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Filter bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--secondary)] rounded-md w-fit">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={cn(
                'px-3 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap',
                filter === f.id
                  ? 'bg-[var(--card)] text-[var(--foreground)] shadow-sm'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search startup, YC batch, or role..."
            className="pl-8 h-9 text-xs"
          />
        </div>
      </div>

      {loading ? (
        <div className="h-64 rounded-md bg-[var(--secondary)] animate-pulse" />
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center space-y-3">
            <Send className="h-8 w-8 text-[var(--accent)] mx-auto" />
            <div className="text-base font-semibold">No Founder Outreach Targets Yet</div>
            <p className="text-sm text-[var(--muted-foreground)] max-w-lg mx-auto">
              AutoApply only adds startups with verified, currently open roles that pass your seniority and eligibility filters.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setAddModalOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                Add Startup Manually
              </Button>
              <Button
                variant="accent"
                size="sm"
                onClick={() => void handleDiscoverFounders(true)}
                disabled={discovering}
              >
                {discovering && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Scan Actively Hiring YC &amp; Startup Roles
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Master List */}
          <Card className="lg:col-span-5">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                Hiring Startups ({items.length})
              </CardTitle>
              <CardDescription>
                Every entry is backed by a verified open role
              </CardDescription>
            </CardHeader>
            <CardContent className="p-2 divide-y divide-[var(--border)] max-h-[680px] overflow-y-auto">
              {items.map((item) => {
                const isSelected = item.id === selected?.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className={cn(
                      'w-full text-left p-3 rounded-md transition-colors cursor-pointer space-y-1',
                      isSelected
                        ? 'bg-[var(--secondary)]'
                        : 'hover:bg-[var(--secondary)]/50'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm truncate">{item.company}</span>
                      <span className="text-[11px] font-medium text-[var(--accent)] shrink-0">
                        {item.ycBatch || item.startupTag}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--foreground)] truncate">{item.roleTitle}</div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]">
                      <span className="truncate">
                        {item.founderName} · {item.location || 'Remote'}
                      </span>
                      <span className="shrink-0 capitalize">
                        {item.status === 'sent_email'
                          ? 'Emailed'
                          : item.status === 'opened_linkedin'
                            ? 'LinkedIn Opened'
                            : item.founderEmail
                              ? 'Email + LinkedIn'
                              : 'LinkedIn'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </CardContent>
          </Card>

          {/* Right Composer */}
          {selected && (
            <Card className="lg:col-span-7 overflow-hidden">
              {(draftingSlm || regenerating) && <div className="h-1 w-full google-aurora-bar" />}
              <CardHeader className="border-b border-[var(--border)] space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-lg">{selected.company}</CardTitle>
                      <span className="text-xs font-medium text-[var(--accent)]">
                        {selected.ycBatch || selected.startupTag}
                      </span>
                      <span className="text-xs text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Actively Hiring
                      </span>
                    </div>
                    <CardDescription className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span>
                        Open role: <span className="font-medium text-[var(--foreground)]">{selected.roleTitle}</span> · {selected.location} · Source: {selected.verifiedSource}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className="inline-flex items-center gap-1 text-[var(--foreground)] font-medium"
                        title={new Date(selected.updatedAt || selected.createdAt).toLocaleString()}
                      >
                        <Clock className="h-3 w-3 text-[var(--muted-foreground)]" />
                        {formatRelativePostedTime(selected.updatedAt, selected.createdAt)}
                      </span>
                    </CardDescription>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {sanitizeExternalHref(selected.jobUrl) && (
                      <a
                        href={sanitizeExternalHref(selected.jobUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-md border border-[var(--border)] hover:bg-[var(--secondary)]"
                      >
                        View Role
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => void handleSkip()}>
                      <SkipForward className="h-3.5 w-3.5" />
                      Skip
                    </Button>
                  </div>
                </div>

                {/* Channel Tabs & Persona Playbook Switcher */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setChannel('email')}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border cursor-pointer',
                        channel === 'email'
                          ? 'border-[var(--accent)] bg-[var(--secondary)] text-[var(--foreground)]'
                          : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                      )}
                    >
                      <Mail className="h-3.5 w-3.5 text-[var(--accent)]" />
                      Direct Email {selected.founderEmail ? '· Ready' : ''}
                    </button>
                    <button
                      type="button"
                      onClick={() => setChannel('linkedin')}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border cursor-pointer',
                        channel === 'linkedin'
                          ? 'border-[var(--accent)] bg-[var(--secondary)] text-[var(--foreground)]'
                          : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                      )}
                    >
                      <Linkedin className="h-3.5 w-3.5 text-[var(--accent)]" />
                      LinkedIn Message
                    </button>
                  </div>

                  {/* Recipient Playbook Switcher */}
                  <div
                    className="flex flex-wrap items-center gap-1 p-0.5 rounded-md bg-[var(--secondary)]"
                    role="group"
                    aria-label="Outreach recipient persona"
                  >
                    {PERSONA_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleApplyPersona(opt.id)}
                        title={opt.hint}
                        className={cn(
                          'px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap',
                          persona === opt.id
                            ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                            : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="p-5 space-y-5">
                {/* Local SLM Tone & Personalization Strip */}
                <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Cpu className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                      <span className="text-xs font-semibold">Local SLM Message Writer</span>
                      {slmEngineNote && (
                        <span className="text-[11px] font-mono text-[var(--muted-foreground)]">
                          · {slmEngineNote}
                        </span>
                      )}
                    </div>
                    <div
                      className="flex items-center gap-1 p-0.5 rounded bg-[var(--secondary)]"
                      role="group"
                      aria-label="Local SLM tone selector"
                    >
                      {(['concise', 'technical', 'warm'] as const).map((toneOpt) => (
                        <button
                          key={toneOpt}
                          type="button"
                          onClick={() => setSlmTone(toneOpt)}
                          className={cn(
                            'px-2.5 py-1 rounded text-[11px] font-medium capitalize transition-colors cursor-pointer',
                            slmTone === toneOpt
                              ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                          )}
                        >
                          {toneOpt}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2 items-end">
                    <div className="flex-1 w-full space-y-1">
                      <Label htmlFor="outreach-custom-note" className="text-xs">
                        Personalize Angle (optional)
                      </Label>
                      <Input
                        id="outreach-custom-note"
                        value={customNote}
                        onChange={(e) => setCustomNote(e.target.value)}
                        placeholder="e.g. Highlight my TypeScript project & immediate internship availability"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="accent"
                        size="sm"
                        onClick={() => void handleDraftWithSlm()}
                        disabled={draftingSlm || regenerating}
                        className="h-8"
                      >
                        {draftingSlm ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        Draft with Local SLM
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleRegenerate()}
                        disabled={regenerating || draftingSlm}
                        className="h-8"
                      >
                        {regenerating ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Reset Both
                      </Button>
                    </div>
                  </div>
                </div>

                {channel === 'linkedin' ? (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="founder-name-li" className="text-xs">Founder / Hiring Lead</Label>
                        <Input
                          id="founder-name-li"
                          value={founderName}
                          onChange={(e) => setFounderName(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="founder-li-url" className="text-xs">LinkedIn Profile / Founder Search</Label>
                        <Input
                          id="founder-li-url"
                          value={founderLinkedinUrl}
                          onChange={(e) => setFounderLinkedinUrl(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="li-note" className="text-xs">
                          Connection Invite Note ({linkedinNote.length}/300 chars)
                        </Label>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void handleCopy('note', linkedinNote)}
                        >
                          {copiedField === 'note' ? (
                            <Check className="h-3 w-3 text-emerald-500" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy Note
                        </Button>
                      </div>
                      <Textarea
                        id="li-note"
                        rows={3}
                        value={linkedinNote}
                        onChange={(e) => setLinkedinNote(e.target.value)}
                        className="text-xs leading-relaxed"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="li-dm" className="text-xs">
                          Full Tailored LinkedIn Message
                        </Label>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void handleCopy('dm', linkedinMessage)}
                        >
                          {copiedField === 'dm' ? (
                            <Check className="h-3 w-3 text-emerald-500" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy Message
                        </Button>
                      </div>
                      <Textarea
                        id="li-dm"
                        rows={8}
                        value={linkedinMessage}
                        onChange={(e) => setLinkedinMessage(e.target.value)}
                        className={cn('text-xs leading-relaxed', draftingSlm && 'google-shimmer')}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                      <Button variant="outline" size="sm" onClick={() => void handleSaveDraft()} disabled={saving}>
                        Save Draft
                      </Button>

                      <a
                        href={
                          sanitizeExternalHref(founderLinkedinUrl) ||
                          `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${selected.company} founder`)}`
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => void handleOpenedLinkedin()}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-foreground)] px-3.5 py-2 text-xs font-medium hover:opacity-90"
                      >
                        <Linkedin className="h-3.5 w-3.5" />
                        Open LinkedIn &amp; Message Founder
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Live Cold-Email Quality Meter */}
                    {emailQuality && (
                      <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                'px-2 py-0.5 rounded font-mono font-bold text-xs border',
                                emailQuality.grade.startsWith('A')
                                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                  : emailQuality.grade.startsWith('B')
                                    ? 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-400'
                                    : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                              )}
                            >
                              Email Grade {emailQuality.grade}
                            </span>
                            <span className="font-medium text-[var(--foreground)]">
                              Reply-Rate Quality ({emailQuality.score}/100)
                            </span>
                          </div>
                          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                            {emailQuality.wordCount} words · Subject {emailQuality.subjectLength}c
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                          {emailQuality.checks.map((chk) => (
                            <div
                              key={chk.id}
                              title={chk.tip}
                              className="flex items-center gap-1.5 text-[11px]"
                            >
                              {chk.passed ? (
                                <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              ) : (
                                <AlertCircle className="h-3 w-3 text-amber-600 dark:text-amber-400 shrink-0" />
                              )}
                              <span
                                className={
                                  chk.passed
                                    ? 'text-[var(--foreground)]'
                                    : 'text-amber-700 dark:text-amber-400'
                                }
                              >
                                {chk.label}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Direct Founder / HR Contact Finder Strip */}
                    {contactLinks && (
                      <div className="rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 text-[var(--muted-foreground)]">
                          <UserSearch className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                          <span>
                            Find verified contact
                            {contactLinks.companyDomain ? ` (${contactLinks.companyDomain})` : ''}:
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={contactLinks.founderLinkedinSearch}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)] text-[11px] font-medium"
                          >
                            Founder / CTO
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                          <a
                            href={contactLinks.hrLinkedinSearch}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)] text-[11px] font-medium"
                          >
                            HR / Recruiters
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                          <a
                            href={contactLinks.hiringManagerLinkedinSearch}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)] text-[11px] font-medium"
                          >
                            Hiring Manager
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        </div>
                      </div>
                    )}

                    {/* Google Workspace Gmail connection strip */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <ShieldCheck className="h-4 w-4 text-[var(--accent)] shrink-0" />
                        <span className="truncate">
                          {gmailUserEmail
                            ? `Gmail connected as ${gmailUserEmail} (sends via Gmail API after confirmation)`
                            : 'Open directly in Gmail / Mail App, or sign in with Google to send via Gmail API.'}
                        </span>
                      </div>
                      {gmailUserEmail ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs shrink-0"
                          onClick={() => void handleSignOutGmail()}
                        >
                          <LogOut className="h-3 w-3" />
                          Sign Out
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs shrink-0"
                          onClick={() => void handleSignInGmail()}
                          disabled={signingInGoogle}
                        >
                          {signingInGoogle ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Mail className="h-3 w-3" />
                          )}
                          Connect Gmail API
                        </Button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label htmlFor="founder-email-to" className="text-xs">
                          Founder / HR / Recruiter Email
                        </Label>
                        <Input
                          id="founder-email-to"
                          type="email"
                          value={founderEmail}
                          onChange={(e) => setFounderEmail(e.target.value)}
                          placeholder="founders@company.com or careers@company.com"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="founder-email-subject" className="text-xs">
                          Email Subject
                        </Label>
                        <Input
                          id="founder-email-subject"
                          value={emailSubject}
                          onChange={(e) => setEmailSubject(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>

                    {!founderEmail && (
                      <div className="text-xs text-[var(--muted-foreground)] bg-[var(--background)] border border-[var(--border)] rounded-md px-3 py-2">
                        No direct email was published on this job post (AutoApply never fabricates
                        addresses). Paste a verified Founder/HR email above, use the LinkedIn
                        Contact Finder links, or click <strong>Open in Gmail</strong> to pre-fill
                        subject &amp; body.
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="founder-email-body" className="text-xs">
                          Tailored Email Body
                        </Label>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void handleCopy('email', `${emailSubject}\n\n${emailBody}`)}
                        >
                          {copiedField === 'email' ? (
                            <Check className="h-3 w-3 text-emerald-500" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy Email
                        </Button>
                      </div>
                      <Textarea
                        id="founder-email-body"
                        rows={9}
                        value={emailBody}
                        onChange={(e) => setEmailBody(e.target.value)}
                        className={cn('text-xs leading-relaxed', draftingSlm && 'google-shimmer')}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)]">
                      <Button variant="outline" size="sm" onClick={() => void handleSaveDraft()} disabled={saving}>
                        Save Draft
                      </Button>

                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={gmailComposeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)]"
                        >
                          <Mail className="h-3.5 w-3.5 text-[var(--accent)]" />
                          Open in Gmail
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        <a
                          href={mailtoUrl}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] hover:bg-[var(--secondary)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)]"
                        >
                          Mail App
                        </a>
                        <Button
                          variant="accent"
                          size="sm"
                          onClick={() => setConfirmSendOpen(true)}
                          disabled={sendingEmail || !founderEmail.trim() || !emailSubject.trim()}
                        >
                          <Send className="h-3.5 w-3.5" />
                          Review &amp; Send
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Mandatory Send Email Confirmation Modal */}
      {confirmSendOpen && selected && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm sending email to founder"
        >
          <div className="w-full max-w-xl rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-lg">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
              <div>
                <h2 className="text-base font-semibold">Confirm Founder Email</h2>
                <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                  Review details carefully before AutoApply sends this email via{' '}
                  {hasGmailToken ? `Gmail API (${gmailUserEmail})` : 'SMTP'}.
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setConfirmSendOpen(false)}
                aria-label="Cancel email confirmation"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-4 gap-2">
                <span className="text-[var(--muted-foreground)]">Recipient</span>
                <span className="col-span-3 font-mono font-medium break-all">{founderEmail}</span>
                <span className="text-[var(--muted-foreground)]">Startup &amp; Role</span>
                <span className="col-span-3 font-medium">
                  {selected.company} — {selected.roleTitle}
                </span>
                <span className="text-[var(--muted-foreground)]">Subject</span>
                <span className="col-span-3 font-medium">{emailSubject}</span>
              </div>

              <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3 max-h-56 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                {emailBody}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-[var(--border)] bg-[var(--background)] rounded-b-lg">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmSendOpen(false)}
                disabled={sendingEmail}
              >
                Cancel
              </Button>
              <Button
                variant="accent"
                size="sm"
                onClick={() => void handleConfirmSendEmail()}
                disabled={sendingEmail}
              >
                {sendingEmail ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                Confirm &amp; Send Email
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Add Custom YC / Startup Founder Modal */}
      {addModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Add startup founder target"
        >
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col rounded-lg border border-[var(--border)] bg-[var(--card)] text-[var(--card-foreground)] shadow-lg">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)] shrink-0">
              <div>
                <h2 className="text-base font-semibold">Add Startup Founder to Outreach</h2>
                <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                  Enter a genuine startup currently hiring for a role you want. AutoApply will draft tailored LinkedIn &amp; Email messages using your real profile &amp; projects.
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setAddModalOpen(false)}
                aria-label="Close add startup modal"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="custom-co" className="text-xs">Startup Name *</Label>
                  <Input
                    id="custom-co"
                    value={newCompany}
                    onChange={(e) => setNewCompany(e.target.value)}
                    placeholder="e.g. PostHog or Cal.com"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-role" className="text-xs">Open Role Title *</Label>
                  <Input
                    id="custom-role"
                    value={newRoleTitle}
                    onChange={(e) => setNewRoleTitle(e.target.value)}
                    placeholder="e.g. Software Engineer Intern / Junior Full-Stack"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-yc" className="text-xs">YC Batch (optional)</Label>
                  <Input
                    id="custom-yc"
                    value={newYcBatch}
                    onChange={(e) => setNewYcBatch(e.target.value)}
                    placeholder="e.g. YC W25"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-loc" className="text-xs">Location</Label>
                  <Input
                    id="custom-loc"
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    placeholder="Remote / Bengaluru / San Francisco"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-fname" className="text-xs">Founder Name (optional)</Label>
                  <Input
                    id="custom-fname"
                    value={newFounderName}
                    onChange={(e) => setNewFounderName(e.target.value)}
                    placeholder="Leave blank to address Founding Team"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-femail" className="text-xs">Verified Founder Email (optional)</Label>
                  <Input
                    id="custom-femail"
                    type="email"
                    value={newFounderEmail}
                    onChange={(e) => setNewFounderEmail(e.target.value)}
                    placeholder="founder@startup.com"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-fli" className="text-xs">Founder LinkedIn URL (optional)</Label>
                  <Input
                    id="custom-fli"
                    value={newFounderLinkedin}
                    onChange={(e) => setNewFounderLinkedin(e.target.value)}
                    placeholder="https://www.linkedin.com/in/..."
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="custom-jurl" className="text-xs">Job Posting URL (optional)</Label>
                  <Input
                    id="custom-jurl"
                    value={newJobUrl}
                    onChange={(e) => setNewJobUrl(e.target.value)}
                    placeholder="https://www.workatastartup.com/jobs/..."
                  />
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor="custom-ctx" className="text-xs">
                  What the startup is building / job context (optional)
                </Label>
                <Textarea
                  id="custom-ctx"
                  rows={3}
                  value={newContext}
                  onChange={(e) => setNewContext(e.target.value)}
                  placeholder="Paste 1-2 lines from their careers page or YC description so the outreach references their exact product..."
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-[var(--border)] bg-[var(--background)] rounded-b-lg shrink-0">
              <Button variant="outline" size="sm" onClick={() => setAddModalOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="accent"
                size="sm"
                onClick={() => void handleCreateCustom()}
                disabled={creatingCustom || !newCompany.trim() || !newRoleTitle.trim()}
              >
                {creatingCustom ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Generate Tailored Outreach
              </Button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
