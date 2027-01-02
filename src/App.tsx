import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { FileUp, Menu, Moon, Search, Sun } from 'lucide-react';
import {
  DEFAULT_APP_SETTINGS,
  type AppNotificationRecord,
  type AppSettings,
  type AuditLogRecord,
  type AuthUser,
  type AutoApplyPreflightStatus,
  type NavSection,
  type PlatformInfo,
  type SecretStatus,
  type WorkspaceStats,
} from '@autoapply/shared';
import { ipcClient, setAuthToken, setUnauthorizedHandler } from '@/lib/ipcClient';
import { AuthScreen } from '@/components/AuthScreen';
import { AccountModal } from '@/components/AccountModal';
import { AutoApplyPreflightModal } from '@/components/AutoApplyPreflightModal';
import { CommandPalette } from '@/components/CommandPalette';
import { KeyboardShortcutsModal } from '@/components/KeyboardShortcutsModal';
import { NeedsReviewModal } from '@/components/NeedsReviewModal';
import { NotificationBell } from '@/components/NotificationBell';
import { NAV_ITEMS, Sidebar } from '@/components/Sidebar';
import { OnboardingWizard } from '@/components/OnboardingWizard';
import { ToastContainer, type ToastItem } from '@/components/ToastContainer';
import { DashboardView } from '@/components/views/DashboardView';
import { Button } from '@/components/ui/button';

const SettingsView = lazy(() =>
  import('@/components/views/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const LogsView = lazy(() =>
  import('@/components/views/LogsView').then((m) => ({ default: m.LogsView }))
);
const ProfileView = lazy(() =>
  import('@/components/views/ProfileView').then((m) => ({ default: m.ProfileView }))
);
const ProjectsView = lazy(() =>
  import('@/components/views/ProjectsView').then((m) => ({ default: m.ProjectsView }))
);
const JobsView = lazy(() =>
  import('@/components/views/JobsView').then((m) => ({ default: m.JobsView }))
);
const ApplicationsView = lazy(() =>
  import('@/components/views/ApplicationsView').then((m) => ({ default: m.ApplicationsView }))
);
const ReviewQueueView = lazy(() =>
  import('@/components/views/ReviewQueueView').then((m) => ({ default: m.ReviewQueueView }))
);
const InboxView = lazy(() =>
  import('@/components/views/InboxView').then((m) => ({ default: m.InboxView }))
);
const FounderOutreachView = lazy(() =>
  import('@/components/views/FounderOutreachView').then((m) => ({ default: m.FounderOutreachView }))
);
const ActionCenterView = lazy(() =>
  import('@/components/views/ActionCenterView').then((m) => ({ default: m.ActionCenterView }))
);
const AdminView = lazy(() =>
  import('@/components/views/AdminView').then((m) => ({ default: m.AdminView }))
);

export default function App() {
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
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
  const [notifications, setNotifications] = useState<AppNotificationRecord[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modals & essential utilities
  const [wizardOpen, setWizardOpen] = useState(false);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [globalReviewOpen, setGlobalReviewOpen] = useState(false);
  const [globalPreflightOpen, setGlobalPreflightOpen] = useState(false);
  const [globalPreflightStatus, setGlobalPreflightStatus] =
    useState<AutoApplyPreflightStatus | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [tailorJobId, setTailorJobId] = useState<number | null>(null);
  const [outreachTargetId, setOutreachTargetId] = useState<number | null>(null);
  const [profileInitialTab, setProfileInitialTab] = useState<
    'details' | 'resume-import' | 'answer-bank'
  >('details');
  const pendingGChordRef = useRef<number | null>(null);

  const pushToast = useCallback(
    (message: string, kind: 'success' | 'error' | 'info' = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    let active = true;
    void ipcClient
      .invoke('auth:me')
      .then((res) => {
        if (!active) return;
        if (res.user) {
          setAuthUser(res.user);
        }
      })
      .catch((err) => {
        if (!active) return;
        console.warn('Could not restore session on startup:', err);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthUser(null);
      setAccountModalOpen(false);
      setCommandPaletteOpen(false);
      pushToast('Session expired. Please sign in again.', 'info');
    });
    return () => setUnauthorizedHandler(null);
  }, [pushToast]);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('notifications:list');
      setNotifications(res.notifications);
      setUnreadNotifications(res.unreadCount);
    } catch (err) {
      console.warn('Failed to refresh notifications:', err);
    }
  }, []);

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
    setWizardOpen(true);
  }, []);

  const refreshStatsAndAudit = useCallback(async () => {
    const [statsRes, auditRes] = await Promise.all([
      ipcClient.invoke('db:stats'),
      ipcClient.invoke('audit:list', { limit: 20 }),
    ]);
    setStats(statsRes);
    setAuditLogs(auditRes.entries);
    void loadNotifications();
  }, [loadNotifications]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, statsRes, auditRes, platformRes, notifRes] = await Promise.all([
        ipcClient.invoke('settings:get'),
        ipcClient.invoke('db:stats'),
        ipcClient.invoke('audit:list', { limit: 20 }),
        ipcClient.invoke('app:getPlatformInfo'),
        ipcClient.invoke('notifications:list'),
      ]);
      setSettings(settingsRes.settings);
      setSecrets(settingsRes.secrets);
      setStats(statsRes);
      setAuditLogs(auditRes.entries);
      setPlatformInfo(platformRes);
      setNotifications(notifRes.notifications);
      setUnreadNotifications(notifRes.unreadCount);
      setError(null);
      return { settings: settingsRes.settings, stats: statsRes };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authUser) return;
    void loadAll().then((loaded) => {
      if (!loaded) return;
      const params = new URLSearchParams(window.location.search);
      const autostart = params.get('autostart') === '1';
      if (!autostart && (!loaded.settings.onboardingCompleted || loaded.stats.skillsCount === 0)) {
        setWizardOpen(true);
      }
    });
  }, [authUser, loadAll]);

  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  // Global keyboard shortcuts: Cmd/Ctrl+K, ?, and G-chord navigation
  useEffect(() => {
    if (!authUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }

      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isEditable || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsModalOpen((open) => !open);
        return;
      }

      const lower = e.key.toLowerCase();
      if (pendingGChordRef.current !== null) {
        window.clearTimeout(pendingGChordRef.current);
        pendingGChordRef.current = null;
        if (lower === 'h') setActiveSection('dashboard');
        else if (lower === 'a') setActiveSection('action-center');
        else if (lower === 'j') setActiveSection('jobs');
        else if (lower === 'o') setActiveSection('outreach');
        else if (lower === 'i') setActiveSection('inbox');
        else if (lower === 'p') setActiveSection('profile');
        else if (lower === 's') setActiveSection('settings');
        return;
      }

      if (lower === 'g') {
        pendingGChordRef.current = window.setTimeout(() => {
          pendingGChordRef.current = null;
        }, 900);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (pendingGChordRef.current !== null) {
        window.clearTimeout(pendingGChordRef.current);
      }
    };
  }, [authUser]);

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

  const handleExportCsv = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('applications:exportCsv');
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      pushToast(`Exported ${res.rowCount} application(s) to ${res.fileName}.`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not export CSV.', 'error');
    }
  }, [pushToast]);

  const handleSignOut = useCallback(async () => {
    try {
      await ipcClient.invoke('auth:logout', {});
    } catch {
      // ignore if already expired
    } finally {
      setAuthToken(null);
      setAuthUser(null);
      setAccountModalOpen(false);
      setCommandPaletteOpen(false);
      setActiveSection('dashboard');
      pushToast('Signed out safely.', 'info');
    }
  }, [pushToast]);

  const handleStartAutoApplyFromModal = useCallback(async () => {
    const preflight = await ipcClient.invoke('apply:getPreflightStatus');
    if (!preflight.ready) {
      setGlobalPreflightStatus(preflight);
      setGlobalPreflightOpen(true);
      setActiveSection('jobs');
      return;
    }
    await ipcClient.invoke('apply:startAutonomous', {});
    setActiveSection('jobs');
    await refreshStatsAndAudit();
  }, [refreshStatsAndAudit]);

  if (authChecking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)] text-[var(--muted-foreground)] text-sm">
        Restoring workspace session...
      </div>
    );
  }

  if (!authUser) {
    return (
      <>
        <AuthScreen
          onAuthenticated={(user) => {
            setAuthUser(user);
            pushToast(`Welcome, ${user.fullName.split(' ')[0]}!`, 'success');
          }}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  const isAdminUser = authUser.isAdmin === true;
  const effectiveSection: NavSection =
    activeSection === 'admin' && !isAdminUser ? 'dashboard' : activeSection;
  const activeLabel =
    effectiveSection === 'admin'
      ? 'Admin Console'
      : (NAV_ITEMS.find((i) => i.id === effectiveSection)?.label ?? 'Home');
  const userInitials = authUser.fullName
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="min-h-screen flex bg-[var(--background)] text-[var(--foreground)]">
      <Sidebar
        activeSection={effectiveSection}
        onSelect={(section) => {
          if (section === 'admin' && !isAdminUser) return;
          if (section === 'profile') setProfileInitialTab('details');
          setActiveSection(section);
        }}
        activeProvider={settings.activeProvider}
        eligibleJobsCount={stats?.eligibleJobsCount ?? 0}
        reviewQueueCount={stats?.reviewQueueCount ?? 0}
        isAdmin={isAdminUser}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 border-b border-[var(--border)] bg-[var(--card)] px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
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

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              data-testid="command-palette-trigger"
              aria-label="Quick search"
              className="hidden sm:inline-flex items-center gap-2 h-8 px-2.5 rounded-md border border-[var(--border)] bg-[var(--background)] text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:border-[var(--accent)]/50 transition-colors cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Search</span>
              <kbd className="font-mono text-[10px] px-1 py-0.5 rounded bg-[var(--secondary)] text-[var(--muted-foreground)]">
                ⌘K
              </kbd>
            </button>

            <NotificationBell
              notifications={notifications}
              unreadCount={unreadNotifications}
              onRefresh={loadNotifications}
              onNavigate={setActiveSection}
              onOpenNeedsReview={() => setGlobalReviewOpen(true)}
            />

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

            <Button
              variant="outline"
              size="sm"
              onClick={() => setWizardOpen(true)}
              className="whitespace-nowrap shrink-0"
            >
              <FileUp className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Upload Resume</span>
            </Button>

            <button
              type="button"
              onClick={() => setAccountModalOpen(true)}
              data-testid="account-menu-trigger"
              aria-label="Account and Security"
              title={`${authUser.fullName} (${authUser.email})`}
              className="h-8 w-8 rounded-full bg-[var(--accent)]/15 text-[var(--accent)] hover:bg-[var(--accent)]/25 font-semibold text-xs flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              {userInitials || 'U'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-8 max-w-[1160px] w-full mx-auto">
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
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={effectiveSection}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              >
                <Suspense
                  fallback={
                    <div className="space-y-4">
                      <div className="h-7 w-48 rounded bg-[var(--secondary)] animate-pulse" />
                      <div className="h-40 rounded-lg bg-[var(--secondary)] animate-pulse" />
                    </div>
                  }
                >
                  {effectiveSection === 'dashboard' ? (
                    <DashboardView
                      authUser={authUser}
                      settings={settings}
                      secrets={secrets}
                      stats={stats}
                      auditLogs={auditLogs}
                      platformInfo={platformInfo}
                      onNavigate={setActiveSection}
                      onOpenOnboarding={() => setWizardOpen(true)}
                      onOpenResumeImport={handleOpenResumeImport}
                      onRefreshWorkspace={refreshStatsAndAudit}
                      onUpdateSettings={handleUpdateSettings}
                      onToast={pushToast}
                    />
                  ) : effectiveSection === 'action-center' ? (
                    <ActionCenterView
                      settings={settings}
                      secrets={secrets}
                      onNavigate={setActiveSection}
                      onOpenOnboarding={() => setWizardOpen(true)}
                      onRefreshWorkspace={refreshStatsAndAudit}
                      onTailorJob={handleOpenTailorStudio}
                      onToast={pushToast}
                    />
                  ) : effectiveSection === 'admin' && isAdminUser ? (
                    <AdminView onToast={pushToast} />
                  ) : effectiveSection === 'jobs' ? (
                    <JobsView
                      onRefreshStats={refreshStatsAndAudit}
                      onTailorJob={handleOpenTailorStudio}
                      onMessageFounder={handleMessageFounderForJob}
                      onNavigateToProfile={() => {
                        setProfileInitialTab('details');
                        setActiveSection('profile');
                      }}
                      onNavigateToSettings={() => setActiveSection('settings')}
                      onToast={pushToast}
                    />
                  ) : effectiveSection === 'outreach' ? (
                    <FounderOutreachView
                      initialOutreachId={outreachTargetId}
                      onRefreshStats={refreshStatsAndAudit}
                    />
                  ) : effectiveSection === 'applications' ? (
                    <ApplicationsView
                      initialJobId={tailorJobId}
                      onRefreshStats={refreshStatsAndAudit}
                      onNavigateToJobs={() => setActiveSection('jobs')}
                    />
                  ) : effectiveSection === 'review-queue' ? (
                    <ReviewQueueView
                      settings={settings}
                      onRefreshStats={refreshStatsAndAudit}
                      onNavigateToJobs={() => setActiveSection('jobs')}
                      onTailorJob={handleOpenTailorStudio}
                    />
                  ) : effectiveSection === 'profile' ? (
                    <ProfileView
                      initialTab={profileInitialTab}
                      onRefreshStats={refreshStatsAndAudit}
                      onGoToDashboard={() => setActiveSection('dashboard')}
                    />
                  ) : effectiveSection === 'projects' ? (
                    <ProjectsView onRefreshStats={refreshStatsAndAudit} />
                  ) : effectiveSection === 'settings' ? (
                    <SettingsView
                      settings={settings}
                      secrets={secrets}
                      stats={stats}
                      onSaveSettings={handleUpdateSettings}
                      onRefreshData={async () => {
                        await loadAll();
                      }}
                    />
                  ) : effectiveSection === 'logs' ? (
                    <LogsView />
                  ) : (
                    <InboxView
                      settings={settings}
                      onRefreshStats={refreshStatsAndAudit}
                      onExportCsv={handleExportCsv}
                    />
                  )}
                </Suspense>
              </motion.div>
            </AnimatePresence>
          )}
        </main>
      </div>

      <OnboardingWizard
        open={wizardOpen}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onStartAutoApply={handleStartAutoApplyFromModal}
        onGoToJobs={() => setActiveSection('jobs')}
        onRefreshWorkspace={refreshStatsAndAudit}
        onClose={() => setWizardOpen(false)}
      />

      <AccountModal
        open={accountModalOpen}
        user={authUser}
        onClose={() => setAccountModalOpen(false)}
        onUserUpdated={setAuthUser}
        onSignedOut={() => {
          setAuthUser(null);
          setActiveSection('dashboard');
          pushToast('Signed out safely.', 'info');
        }}
        onExportCsv={handleExportCsv}
        onOpenAdmin={isAdminUser ? () => setActiveSection('admin') : undefined}
        onToast={pushToast}
      />

      <CommandPalette
        open={commandPaletteOpen}
        isAdmin={isAdminUser}
        onClose={() => setCommandPaletteOpen(false)}
        onNavigate={(section) => {
          if (section === 'admin' && !isAdminUser) return;
          setActiveSection(section);
        }}
        onOpenResumeUpload={() => setWizardOpen(true)}
        onOpenNeedsReview={() => setGlobalReviewOpen(true)}
        onExportCsv={handleExportCsv}
        onOpenShortcuts={() => setShortcutsModalOpen(true)}
        onOpenAccount={() => setAccountModalOpen(true)}
        onSignOut={handleSignOut}
      />

      <KeyboardShortcutsModal
        open={shortcutsModalOpen}
        onClose={() => setShortcutsModalOpen(false)}
      />

      <NeedsReviewModal
        open={globalReviewOpen}
        onClose={() => setGlobalReviewOpen(false)}
        onUpdated={async () => {
          await refreshStatsAndAudit();
        }}
      />

      <AutoApplyPreflightModal
        open={globalPreflightOpen}
        initialStatus={globalPreflightStatus}
        onClose={() => setGlobalPreflightOpen(false)}
        onConfirmedAndStart={async () => {
          await ipcClient.invoke('apply:startAutonomous', {});
          setActiveSection('jobs');
          await refreshStatsAndAudit();
          pushToast('Auto-Apply started across all eligible jobs.', 'success');
        }}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
