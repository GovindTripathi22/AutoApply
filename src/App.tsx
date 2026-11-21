import { useCallback, useEffect, useState } from 'react';
import { Menu, Moon, Sun } from 'lucide-react';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type AuditLogRecord,
  type NavSection,
  type PlatformInfo,
  type SecretStatus,
  type WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { NAV_ITEMS, Sidebar } from '@/components/Sidebar';
import { OnboardingWizard } from '@/components/OnboardingWizard';
import { DashboardView } from '@/components/views/DashboardView';
import { SettingsView } from '@/components/views/SettingsView';
import { LogsView } from '@/components/views/LogsView';
import { ProfileView } from '@/components/views/ProfileView';
import { ProjectsView } from '@/components/views/ProjectsView';
import { JobsView } from '@/components/views/JobsView';
import { ApplicationsView } from '@/components/views/ApplicationsView';
import { ReviewQueueView } from '@/components/views/ReviewQueueView';
import { InboxView } from '@/components/views/InboxView';
import { FounderOutreachView } from '@/components/views/FounderOutreachView';
import { Button } from '@/components/ui/button';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [secrets, setSecrets] = useState<SecretStatus>({
    geminiKeyConfigured: false,
    groqKeyConfigured: false,
    adzunaConfigured: false,
    joobleConfigured: false,
    smtpPasswordConfigured: false,
    gmailTokenConfigured: false,
    imapPasswordConfigured: false,
    encryptionBackend: 'aes-256-gcm-local',
  });
  const [stats, setStats] = useState<WorkspaceStats | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [tailorJobId, setTailorJobId] = useState<number | null>(null);
  const [outreachTargetId, setOutreachTargetId] = useState<number | null>(null);
  const [profileInitialTab, setProfileInitialTab] = useState<
    'details' | 'resume-import' | 'answer-bank'
  >('details');

  const handleOpenTailorStudio = useCallback((jobId: number) => {
    setTailorJobId(jobId);
    setActiveSection('applications');
  }, []);

  const handleMessageFounderForJob = useCallback(async (jobId: number) => {
    const rec = await ipcClient.invoke('outreach:createForJob', { jobId });
    setOutreachTargetId(rec.id);
    setActiveSection('outreach');
  }, []);

  const handleOpenResumeImport = useCallback(() => {
    setProfileInitialTab('resume-import');
    setActiveSection('profile');
  }, []);

  const refreshStatsAndAudit = useCallback(async () => {
    const [statsRes, auditRes] = await Promise.all([
      ipcClient.invoke('db:stats'),
      ipcClient.invoke('audit:list', { limit: 20 }),
    ]);
    setStats(statsRes);
    setAuditLogs(auditRes.entries);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [settingsRes, statsRes, auditRes, platformRes] = await Promise.all([
        ipcClient.invoke('settings:get'),
        ipcClient.invoke('db:stats'),
        ipcClient.invoke('audit:list', { limit: 20 }),
        ipcClient.invoke('app:getPlatformInfo'),
      ]);
      setSettings(settingsRes.settings);
      setSecrets(settingsRes.secrets);
      setStats(statsRes);
      setAuditLogs(auditRes.entries);
      setPlatformInfo(platformRes);
      setError(null);
      return settingsRes.settings;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll().then((loaded) => {
      if (!loaded) return;
      const params = new URLSearchParams(window.location.search);
      const autostart = params.get('autostart') === '1';
      if (!autostart && !loaded.onboardingCompleted) {
        setWizardOpen(true);
      }
    });
  }, [loadAll]);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      const res = await ipcClient.invoke('settings:update', patch);
      setSettings(res.settings);
      setSecrets(res.secrets);
      await refreshStatsAndAudit();
    },
    [refreshStatsAndAudit]
  );

  const handleToggleTheme = async () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    await handleUpdateSettings({ theme: nextTheme });
  };

  const activeLabel = NAV_ITEMS.find((i) => i.id === activeSection)?.label ?? 'Home';

  return (
    <div className="min-h-screen flex bg-[var(--background)] text-[var(--foreground)]">
      <Sidebar
        activeSection={activeSection}
        onSelect={(section) => {
          if (section === 'profile') setProfileInitialTab('details');
          setActiveSection(section);
        }}
        activeProvider={settings.activeProvider}
        eligibleJobsCount={stats?.eligibleJobsCount ?? 0}
        reviewQueueCount={stats?.reviewQueueCount ?? 0}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 border-b border-[var(--border)] bg-[var(--card)] px-4 sm:px-6 flex items-center justify-between gap-6 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-[var(--muted-foreground)]">AutoApply</span>
              <span className="text-[var(--muted-foreground)]" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-[var(--foreground)] truncate">
                {activeLabel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="ghost"
              size="icon"
              onClick={handleToggleTheme}
              aria-label={settings.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {settings.theme === 'dark' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Moon className="h-4 w-4" />
              )}
            </Button>
            {activeSection !== 'jobs' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setActiveSection('jobs')}
                className="whitespace-nowrap shrink-0"
              >
                Eligible Jobs
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setActiveSection('profile')}
                className="whitespace-nowrap shrink-0"
              >
                My Preferences
              </Button>
            )}
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-8 max-w-[1200px] w-full mx-auto">
          {error && (
            <div className="mb-6 rounded-md border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-4 py-3 text-sm text-red-700 dark:text-red-300">
              Something went wrong: {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-4">
              <div className="h-8 w-64 rounded bg-[var(--secondary)] animate-pulse" />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-24 rounded-lg bg-[var(--secondary)] animate-pulse" />
                ))}
              </div>
            </div>
          ) : activeSection === 'dashboard' ? (
            <DashboardView
              settings={settings}
              secrets={secrets}
              stats={stats}
              auditLogs={auditLogs}
              platformInfo={platformInfo}
              onNavigate={setActiveSection}
              onOpenOnboarding={() => setWizardOpen(true)}
              onOpenResumeImport={handleOpenResumeImport}
              onRefreshWorkspace={refreshStatsAndAudit}
            />
          ) : activeSection === 'jobs' ? (
            <JobsView
              onRefreshStats={refreshStatsAndAudit}
              onTailorJob={handleOpenTailorStudio}
              onMessageFounder={handleMessageFounderForJob}
              onNavigateToProfile={() => {
                setProfileInitialTab('details');
                setActiveSection('profile');
              }}
            />
          ) : activeSection === 'outreach' ? (
            <FounderOutreachView
              initialOutreachId={outreachTargetId}
              onRefreshStats={refreshStatsAndAudit}
            />
          ) : activeSection === 'applications' ? (
            <ApplicationsView
              initialJobId={tailorJobId}
              onRefreshStats={refreshStatsAndAudit}
              onNavigateToJobs={() => setActiveSection('jobs')}
            />
          ) : activeSection === 'review-queue' ? (
            <ReviewQueueView
              settings={settings}
              onRefreshStats={refreshStatsAndAudit}
              onNavigateToJobs={() => setActiveSection('jobs')}
              onTailorJob={handleOpenTailorStudio}
            />
          ) : activeSection === 'profile' ? (
            <ProfileView
              initialTab={profileInitialTab}
              onRefreshStats={refreshStatsAndAudit}
              onGoToDashboard={() => setActiveSection('dashboard')}
            />
          ) : activeSection === 'projects' ? (
            <ProjectsView onRefreshStats={refreshStatsAndAudit} />
          ) : activeSection === 'settings' ? (
            <SettingsView
              settings={settings}
              secrets={secrets}
              stats={stats}
              onSaveSettings={handleUpdateSettings}
              onRefreshData={async () => {
                await loadAll();
              }}
            />
          ) : activeSection === 'logs' ? (
            <LogsView />
          ) : (
            <InboxView settings={settings} onRefreshStats={refreshStatsAndAudit} />
          )}
        </main>
      </div>

      <OnboardingWizard
        open={wizardOpen}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onOpenResumeImport={handleOpenResumeImport}
        onClose={() => setWizardOpen(false)}
      />
    </div>
  );
}
