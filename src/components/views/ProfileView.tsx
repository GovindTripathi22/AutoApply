import { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, Save, Trash2, CheckCircle2 } from 'lucide-react';
import {
  DEFAULT_CANDIDATE_PROFILE,
  type CandidateProfile,
  type ParsedResumeDraft,
  type RemotePreference,
  type SkillCategory,
  type SkillRecord,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { AnswerBankTab } from './profile/AnswerBankTab';
import { ResumeImportTab } from './profile/ResumeImportTab';

type ProfileTab = 'details' | 'resume-import' | 'answer-bank';

const SKILL_CATEGORIES: SkillCategory[] = [
  'Language',
  'Framework',
  'Database',
  'Cloud & DevOps',
  'AI / ML',
  'Tools',
  'Soft Skill',
  'Other',
];

function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ProfileView({
  onRefreshStats,
  initialTab,
  onGoToDashboard,
}: {
  onRefreshStats: () => Promise<void>;
  initialTab?: ProfileTab;
  onGoToDashboard?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<ProfileTab>(initialTab ?? 'details');
  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);
  const [profile, setProfile] = useState<CandidateProfile>(DEFAULT_CANDIDATE_PROFILE);
  const [skills, setSkills] = useState<SkillRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  // Comma-separated string states for clean editing of array preferences
  const [locationsText, setLocationsText] = useState('');
  const [targetRolesText, setTargetRolesText] = useState('');
  const [blacklistCompaniesText, setBlacklistCompaniesText] = useState('');
  const [blacklistKeywordsText, setBlacklistKeywordsText] = useState('');

  // Quick Add Skill form
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillCategory, setNewSkillCategory] = useState<SkillCategory>('Language');
  const [newSkillYears, setNewSkillYears] = useState('2');
  const [addingSkill, setAddingSkill] = useState(false);

  const loadProfileData = useCallback(async () => {
    setLoading(true);
    try {
      const [prof, skillsRes] = await Promise.all([
        ipcClient.invoke('profile:get'),
        ipcClient.invoke('skills:list'),
      ]);
      setProfile(prof);
      setSkills(skillsRes.skills);
      setLocationsText(prof.preferences.preferredLocations.join(', '));
      setTargetRolesText(prof.preferences.targetRoles.join(', '));
      setBlacklistCompaniesText(prof.preferences.blacklistCompanies.join(', '));
      setBlacklistKeywordsText(prof.preferences.blacklistKeywords.join(', '));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfileData();
  }, [loadProfileData]);

  const handleSaveProfile = async () => {
    setSaving(true);
    setSaveMessage(null);
    try {
      const saved = await ipcClient.invoke('profile:save', {
        ...profile,
        preferences: {
          ...profile.preferences,
          preferredLocations: parseCommaList(locationsText),
          targetRoles: parseCommaList(targetRolesText),
          blacklistCompanies: parseCommaList(blacklistCompaniesText),
          blacklistKeywords: parseCommaList(blacklistKeywordsText),
        },
      });
      setProfile(saved);
      const rescored = await ipcClient.invoke('matching:rescoreAll', {
        onlyStaleOrUnscored: false,
      });
      setSaveMessage(
        `Saved · ${rescored.eligibleCount} eligible job${rescored.eligibleCount === 1 ? '' : 's'} matched`
      );
      await onRefreshStats();
    } finally {
      setSaving(false);
    }
  };

  const handleAddSkill = async () => {
    if (!newSkillName.trim()) return;
    setAddingSkill(true);
    try {
      await ipcClient.invoke('skills:upsert', {
        name: newSkillName.trim(),
        category: newSkillCategory,
        years: Math.max(0, Number(newSkillYears) || 0),
      });
      setNewSkillName('');
      const res = await ipcClient.invoke('skills:list');
      setSkills(res.skills);
      await onRefreshStats();
    } finally {
      setAddingSkill(false);
    }
  };

  const handleDeleteSkill = async (id: number) => {
    await ipcClient.invoke('skills:delete', { id });
    const res = await ipcClient.invoke('skills:list');
    setSkills(res.skills);
    await onRefreshStats();
  };

  const handleApplyResumeDraft = async (draft: ParsedResumeDraft) => {
    const mergedProfile: CandidateProfile = {
      ...profile,
      fullName: draft.fullName || profile.fullName,
      email: draft.email || profile.email,
      phone: draft.phone || profile.phone,
      location: draft.location || profile.location,
      headline: draft.headline || profile.headline,
      summary: draft.summary || profile.summary,
      linkedinUrl: draft.linkedinUrl || profile.linkedinUrl,
      githubUrl: draft.githubUrl || profile.githubUrl,
      portfolioUrl: draft.portfolioUrl || profile.portfolioUrl,
      education: draft.education.length > 0 ? draft.education : profile.education,
      experience: draft.experience.length > 0 ? draft.experience : profile.experience,
      certifications:
        draft.certifications.length > 0 ? draft.certifications : profile.certifications,
      achievements: draft.achievements.length > 0 ? draft.achievements : profile.achievements,
      languages: draft.languages.length > 0 ? draft.languages : profile.languages,
    };

    await ipcClient.invoke('profile:save', mergedProfile);

    for (const sk of draft.skills) {
      if (sk.name.trim()) {
        await ipcClient.invoke('skills:upsert', {
          name: sk.name.trim(),
          category: sk.category,
          years: sk.years,
        });
      }
    }

    for (const proj of draft.projects) {
      if (proj.title.trim()) {
        await ipcClient.invoke('projects:create', {
          ...proj,
          sourceType: 'resume',
        });
      }
    }

    await ipcClient.invoke('matching:rescoreAll', { onlyStaleOrUnscored: false });
    await loadProfileData();
    await onRefreshStats();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">My Profile &amp; Job Preferences</h1>
          <p className="text-sm text-[var(--muted-foreground)] mt-1">
            Your Target Roles, Work Mode, Preferred Locations, and Minimum Salary directly control
            which jobs appear in Eligible for You.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {activeTab === 'details' && (
            <>
              {saveMessage && (
                <span className="text-xs text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {saveMessage}
                </span>
              )}
              <Button variant="accent" size="sm" onClick={handleSaveProfile} disabled={saving}>
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Profile
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1 p-1 bg-[var(--secondary)] rounded-md w-fit">
        {(
          [
            { id: 'details', label: 'Profile & Preferences' },
            { id: 'resume-import', label: 'Resume Import' },
            { id: 'answer-bank', label: 'Answer Bank' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              'px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap',
              activeTab === tab.id
                ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="h-48 rounded-lg bg-[var(--secondary)] animate-pulse" />
      ) : activeTab === 'resume-import' ? (
        <ResumeImportTab
          currentProfile={profile}
          onApplyDraft={handleApplyResumeDraft}
          onGoToPreferences={() => setActiveTab('details')}
          onGoToDashboard={onGoToDashboard}
        />
      ) : activeTab === 'answer-bank' ? (
        <AnswerBankTab />
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Contact &amp; Public Links</CardTitle>
              <CardDescription>
                Used to populate application forms and keep generated resumes strictly accurate.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="prof-fullname">Full Name</Label>
                  <Input
                    id="prof-fullname"
                    value={profile.fullName}
                    onChange={(e) => setProfile({ ...profile, fullName: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="prof-email">Email</Label>
                  <Input
                    id="prof-email"
                    type="email"
                    value={profile.email}
                    onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="prof-phone">Phone</Label>
                  <Input
                    id="prof-phone"
                    value={profile.phone}
                    onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="prof-location">Current Location</Label>
                  <Input
                    id="prof-location"
                    placeholder="City, Country"
                    value={profile.location}
                    onChange={(e) => setProfile({ ...profile, location: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="prof-headline">Headline</Label>
                  <Input
                    id="prof-headline"
                    placeholder="e.g., Full-Stack Software Engineer · TypeScript, Python, SQLite"
                    value={profile.headline}
                    onChange={(e) => setProfile({ ...profile, headline: e.target.value })}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="prof-summary">Professional Summary</Label>
                <Textarea
                  id="prof-summary"
                  rows={3}
                  value={profile.summary}
                  onChange={(e) => setProfile({ ...profile, summary: e.target.value })}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[var(--border)]">
                <div className="space-y-1.5">
                  <Label htmlFor="prof-linkedin">LinkedIn URL</Label>
                  <Input
                    id="prof-linkedin"
                    placeholder="https://linkedin.com/in/..."
                    value={profile.linkedinUrl}
                    onChange={(e) => setProfile({ ...profile, linkedinUrl: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="prof-github">GitHub URL</Label>
                  <Input
                    id="prof-github"
                    placeholder="https://github.com/..."
                    value={profile.githubUrl}
                    onChange={(e) => setProfile({ ...profile, githubUrl: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="prof-portfolio">Portfolio / Website URL</Label>
                  <Input
                    id="prof-portfolio"
                    placeholder="https://..."
                    value={profile.portfolioUrl}
                    onChange={(e) => setProfile({ ...profile, portfolioUrl: e.target.value })}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Skills ({skills.length})</CardTitle>
              <CardDescription>
                Add your real skills and years of experience so AutoApply only matches you to
                fitting jobs.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  aria-label="New skill name"
                  placeholder="Skill name (e.g., TypeScript)"
                  value={newSkillName}
                  onChange={(e) => setNewSkillName(e.target.value)}
                  className="flex-1"
                />
                <Select
                  aria-label="New skill category"
                  value={newSkillCategory}
                  onChange={(e) => setNewSkillCategory(e.target.value as SkillCategory)}
                  className="sm:w-44"
                >
                  {SKILL_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </Select>
                <Input
                  aria-label="Years of experience"
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  value={newSkillYears}
                  onChange={(e) => setNewSkillYears(e.target.value)}
                  className="sm:w-24 font-mono"
                />
                <Button variant="outline" onClick={handleAddSkill} disabled={addingSkill}>
                  {addingSkill ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  Add Skill
                </Button>
              </div>

              {skills.length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--muted-foreground)] border border-[var(--border)] rounded-md">
                  No skills added yet. Add skills above or import your resume.
                </div>
              ) : (
                <div className="overflow-x-auto border border-[var(--border)] rounded-md">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--secondary)]/60 text-left text-[var(--muted-foreground)]">
                        <th className="py-2 px-3 font-medium">Skill</th>
                        <th className="py-2 px-3 font-medium">Category</th>
                        <th className="py-2 px-3 font-medium text-right">Years</th>
                        <th className="py-2 px-3 font-medium">Embedding</th>
                        <th className="py-2 px-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {skills.map((sk) => (
                        <tr key={sk.id} className="hover:bg-[var(--secondary)]/40">
                          <td className="py-2 px-3 font-medium">{sk.name}</td>
                          <td className="py-2 px-3 text-[var(--muted-foreground)]">{sk.category}</td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums">{sk.years}</td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[var(--muted-foreground)]">
                            {sk.hasEmbedding ? sk.embeddingModel ?? 'stored' : 'pending'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteSkill(sk.id)}
                              aria-label={`Delete skill ${sk.name}`}
                              className="text-[var(--muted-foreground)] hover:text-red-600 p-1 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Work Experience ({profile.experience.length})</CardTitle>
                  <CardDescription>Employers, titles, and verifiable bullets</CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setProfile({
                      ...profile,
                      experience: [
                        ...profile.experience,
                        {
                          id: crypto.randomUUID(),
                          company: '',
                          title: '',
                          location: '',
                          startDate: '',
                          endDate: '',
                          current: false,
                          bullets: [],
                        },
                      ],
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Role
                </Button>
              </CardHeader>
              <CardContent className="space-y-4">
                {profile.experience.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                    No experience entries yet.
                  </div>
                ) : (
                  profile.experience.map((exp, idx) => (
                    <div
                      key={exp.id}
                      className="border border-[var(--border)] rounded-md p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">Role #{idx + 1}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setProfile({
                              ...profile,
                              experience: profile.experience.filter((e) => e.id !== exp.id),
                            })
                          }
                          aria-label={`Remove experience ${idx + 1}`}
                          className="text-[var(--muted-foreground)] hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <Input
                          placeholder="Company"
                          value={exp.company}
                          onChange={(e) => {
                            const next = [...profile.experience];
                            next[idx] = { ...exp, company: e.target.value };
                            setProfile({ ...profile, experience: next });
                          }}
                        />
                        <Input
                          placeholder="Job Title"
                          value={exp.title}
                          onChange={(e) => {
                            const next = [...profile.experience];
                            next[idx] = { ...exp, title: e.target.value };
                            setProfile({ ...profile, experience: next });
                          }}
                        />
                        <Input
                          placeholder="Start (e.g. 2022-05)"
                          value={exp.startDate}
                          onChange={(e) => {
                            const next = [...profile.experience];
                            next[idx] = { ...exp, startDate: e.target.value };
                            setProfile({ ...profile, experience: next });
                          }}
                        />
                        <Input
                          placeholder={exp.current ? 'Present' : 'End (e.g. 2025-10)'}
                          disabled={exp.current}
                          value={exp.current ? 'Present' : exp.endDate}
                          onChange={(e) => {
                            const next = [...profile.experience];
                            next[idx] = { ...exp, endDate: e.target.value };
                            setProfile({ ...profile, experience: next });
                          }}
                        />
                      </div>
                      <Textarea
                        rows={2}
                        placeholder="Accomplishment bullets (one per line)"
                        value={exp.bullets.join('\n')}
                        onChange={(e) => {
                          const next = [...profile.experience];
                          next[idx] = {
                            ...exp,
                            bullets: e.target.value.split('\n').filter(Boolean),
                          };
                          setProfile({ ...profile, experience: next });
                        }}
                      />
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle>Education ({profile.education.length})</CardTitle>
                  <CardDescription>Degrees, institutions, and graduation dates</CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setProfile({
                      ...profile,
                      education: [
                        ...profile.education,
                        {
                          id: crypto.randomUUID(),
                          school: '',
                          degree: '',
                          field: '',
                          startDate: '',
                          endDate: '',
                          gpa: '',
                        },
                      ],
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Degree
                </Button>
              </CardHeader>
              <CardContent className="space-y-4">
                {profile.education.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--muted-foreground)]">
                    No education entries yet.
                  </div>
                ) : (
                  profile.education.map((edu, idx) => (
                    <div
                      key={edu.id}
                      className="border border-[var(--border)] rounded-md p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">Education #{idx + 1}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setProfile({
                              ...profile,
                              education: profile.education.filter((x) => x.id !== edu.id),
                            })
                          }
                          aria-label={`Remove education ${idx + 1}`}
                          className="text-[var(--muted-foreground)] hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <Input
                          placeholder="School / University"
                          value={edu.school}
                          onChange={(e) => {
                            const next = [...profile.education];
                            next[idx] = { ...edu, school: e.target.value };
                            setProfile({ ...profile, education: next });
                          }}
                        />
                        <Input
                          placeholder="Degree (e.g. B.Tech, M.S.)"
                          value={edu.degree}
                          onChange={(e) => {
                            const next = [...profile.education];
                            next[idx] = { ...edu, degree: e.target.value };
                            setProfile({ ...profile, education: next });
                          }}
                        />
                        <Input
                          placeholder="Field of Study"
                          value={edu.field}
                          onChange={(e) => {
                            const next = [...profile.education];
                            next[idx] = { ...edu, field: e.target.value };
                            setProfile({ ...profile, education: next });
                          }}
                        />
                        <Input
                          placeholder="Dates (e.g. 2019–2023)"
                          value={edu.endDate}
                          onChange={(e) => {
                            const next = [...profile.education];
                            next[idx] = { ...edu, endDate: e.target.value };
                            setProfile({ ...profile, education: next });
                          }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm">Certifications ({profile.certifications.length})</CardTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setProfile({
                      ...profile,
                      certifications: [
                        ...profile.certifications,
                        { id: crypto.randomUUID(), name: '', issuer: '', date: '' },
                      ],
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {profile.certifications.map((c, idx) => (
                  <div key={c.id} className="space-y-1.5 border border-[var(--border)] rounded p-2.5">
                    <Input
                      placeholder="Certification name"
                      value={c.name}
                      onChange={(e) => {
                        const next = [...profile.certifications];
                        next[idx] = { ...c, name: e.target.value };
                        setProfile({ ...profile, certifications: next });
                      }}
                    />
                    <div className="flex gap-1.5">
                      <Input
                        placeholder="Issuer"
                        value={c.issuer}
                        onChange={(e) => {
                          const next = [...profile.certifications];
                          next[idx] = { ...c, issuer: e.target.value };
                          setProfile({ ...profile, certifications: next });
                        }}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete certification ${idx + 1}`}
                        onClick={() =>
                          setProfile({
                            ...profile,
                            certifications: profile.certifications.filter((x) => x.id !== c.id),
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm">Achievements ({profile.achievements.length})</CardTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setProfile({
                      ...profile,
                      achievements: [
                        ...profile.achievements,
                        { id: crypto.randomUUID(), title: '', description: '' },
                      ],
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {profile.achievements.map((a, idx) => (
                  <div key={a.id} className="space-y-1.5 border border-[var(--border)] rounded p-2.5">
                    <Input
                      placeholder="Achievement title"
                      value={a.title}
                      onChange={(e) => {
                        const next = [...profile.achievements];
                        next[idx] = { ...a, title: e.target.value };
                        setProfile({ ...profile, achievements: next });
                      }}
                    />
                    <div className="flex gap-1.5">
                      <Input
                        placeholder="Details / rank"
                        value={a.description}
                        onChange={(e) => {
                          const next = [...profile.achievements];
                          next[idx] = { ...a, description: e.target.value };
                          setProfile({ ...profile, achievements: next });
                        }}
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete achievement ${idx + 1}`}
                        onClick={() =>
                          setProfile({
                            ...profile,
                            achievements: profile.achievements.filter((x) => x.id !== a.id),
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-sm">Languages ({profile.languages.length})</CardTitle>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setProfile({
                      ...profile,
                      languages: [
                        ...profile.languages,
                        { id: crypto.randomUUID(), name: '', proficiency: 'Fluent' },
                      ],
                    })
                  }
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {profile.languages.map((l, idx) => (
                  <div key={l.id} className="flex gap-1.5 items-center">
                    <Input
                      placeholder="Language"
                      value={l.name}
                      onChange={(e) => {
                        const next = [...profile.languages];
                        next[idx] = { ...l, name: e.target.value };
                        setProfile({ ...profile, languages: next });
                      }}
                    />
                    <Input
                      placeholder="Proficiency"
                      value={l.proficiency}
                      onChange={(e) => {
                        const next = [...profile.languages];
                        next[idx] = { ...l, proficiency: e.target.value };
                        setProfile({ ...profile, languages: next });
                      }}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete language ${idx + 1}`}
                      onClick={() =>
                        setProfile({
                          ...profile,
                          languages: profile.languages.filter((x) => x.id !== l.id),
                        })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Job Preferences &amp; Eligibility Rules</CardTitle>
              <CardDescription>
                Jobs outside your work mode, location, salary floor, or target roles are hidden
                automatically.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="pref-auth">Work Authorization</Label>
                  <Input
                    id="pref-auth"
                    placeholder="e.g., US Citizen, Authorized in India"
                    value={profile.preferences.workAuthorization}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: { ...profile.preferences, workAuthorization: e.target.value },
                      })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-notice">Notice Period</Label>
                  <Input
                    id="pref-notice"
                    placeholder="e.g., Immediate, 30 days"
                    value={profile.preferences.noticePeriod}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: { ...profile.preferences, noticePeriod: e.target.value },
                      })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-current-ctc">Current CTC / Comp</Label>
                  <Input
                    id="pref-current-ctc"
                    placeholder="e.g., 18 LPA / $120k"
                    value={profile.preferences.currentCtc}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: { ...profile.preferences, currentCtc: e.target.value },
                      })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-expected-ctc">Expected CTC / Comp</Label>
                  <Input
                    id="pref-expected-ctc"
                    placeholder="e.g., 26 LPA / $145k"
                    value={profile.preferences.expectedCtc}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: { ...profile.preferences, expectedCtc: e.target.value },
                      })
                    }
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="pref-floor">Salary Floor (Numeric)</Label>
                  <Input
                    id="pref-floor"
                    type="number"
                    min={0}
                    className="font-mono"
                    placeholder="e.g., 110000"
                    value={profile.preferences.salaryFloor ?? ''}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: {
                          ...profile.preferences,
                          salaryFloor: e.target.value ? Number(e.target.value) : null,
                        },
                      })
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-currency">Currency</Label>
                  <Select
                    id="pref-currency"
                    value={profile.preferences.currency}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: { ...profile.preferences, currency: e.target.value },
                      })
                    }
                  >
                    <option value="USD">USD</option>
                    <option value="INR">INR</option>
                    <option value="EUR">EUR</option>
                    <option value="GBP">GBP</option>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-remote">Remote Preference</Label>
                  <Select
                    id="pref-remote"
                    value={profile.preferences.remotePreference}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        preferences: {
                          ...profile.preferences,
                          remotePreference: e.target.value as RemotePreference,
                        },
                      })
                    }
                  >
                    <option value="any">Any</option>
                    <option value="remote">Remote Only</option>
                    <option value="hybrid">Hybrid</option>
                    <option value="onsite">On-site</option>
                  </Select>
                </div>
                <div className="flex items-center justify-between border border-[var(--border)] rounded-md px-3 py-2 mt-5">
                  <Label htmlFor="pref-relocation">Open to Relocation</Label>
                  <Switch
                    id="pref-relocation"
                    checked={profile.preferences.relocation}
                    onCheckedChange={(checked) =>
                      setProfile({
                        ...profile,
                        preferences: { ...profile.preferences, relocation: checked },
                      })
                    }
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[var(--border)]">
                <div className="space-y-1.5">
                  <Label htmlFor="pref-locations">Preferred Locations (comma-separated)</Label>
                  <Input
                    id="pref-locations"
                    placeholder="Remote, Bengaluru, San Francisco, London"
                    value={locationsText}
                    onChange={(e) => setLocationsText(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-roles">Target Roles (comma-separated)</Label>
                  <Input
                    id="pref-roles"
                    placeholder="Full-Stack Engineer, Backend Engineer, AI Engineer"
                    value={targetRolesText}
                    onChange={(e) => setTargetRolesText(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-blacklist-companies">
                    Blacklisted Companies (comma-separated)
                  </Label>
                  <Input
                    id="pref-blacklist-companies"
                    placeholder="Company A, Company B"
                    value={blacklistCompaniesText}
                    onChange={(e) => setBlacklistCompaniesText(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="pref-blacklist-keywords">
                    Blacklisted Keywords (comma-separated)
                  </Label>
                  <Input
                    id="pref-blacklist-keywords"
                    placeholder="unpaid, crypto gambling, cold calling"
                    value={blacklistKeywordsText}
                    onChange={(e) => setBlacklistKeywordsText(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--border)]">
                {saveMessage && (
                  <span className="text-xs text-emerald-600 dark:text-emerald-400">
                    {saveMessage}
                  </span>
                )}
                <Button variant="accent" size="sm" onClick={handleSaveProfile} disabled={saving}>
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save Profile
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
