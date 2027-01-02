import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  Download,
  FileUp,
  Home,
  Inbox,
  Keyboard,
  ListChecks,
  LogOut,
  Search,
  Send,
  Settings,
  ShieldCheck,
  User,
} from 'lucide-react';
import type { NavSection, NormalizedJobRecord } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { cn } from '@/lib/utils';

interface CommandItem {
  id: string;
  group: 'Actions' | 'Navigate' | 'Eligible Jobs';
  label: string;
  subtitle?: string;
  icon: typeof Search;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  isAdmin?: boolean;
  onClose: () => void;
  onNavigate: (section: NavSection) => void;
  onOpenResumeUpload: () => void;
  onOpenNeedsReview: () => void;
  onExportCsv: () => Promise<void>;
  onOpenShortcuts: () => void;
  onOpenAccount: () => void;
  onSignOut: () => Promise<void>;
}

export function CommandPalette({
  open,
  isAdmin = false,
  onClose,
  onNavigate,
  onOpenResumeUpload,
  onOpenNeedsReview,
  onExportCsv,
  onOpenShortcuts,
  onOpenAccount,
  onSignOut,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [jobs, setJobs] = useState<NormalizedJobRecord[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 10);

    let active = true;
    void ipcClient
      .invoke('jobs:list', { includeClosed: false, limit: 60 })
      .then((res) => {
        if (!active) return;
        setJobs(res.jobs.filter((j) => j.hardFilterPassed && j.status !== 'skipped').slice(0, 25));
      })
      .catch((err) => {
        console.warn('Command palette jobs load failed:', err);
      });

    return () => {
      active = false;
    };
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const base: CommandItem[] = [
      {
        id: 'act-resume',
        group: 'Actions',
        label: 'Upload Universal Resume',
        subtitle: 'Scan your complete resume & refresh eligible matches',
        icon: FileUp,
        onSelect: () => {
          onClose();
          onOpenResumeUpload();
        },
      },
      {
        id: 'act-review',
        group: 'Actions',
        label: 'Open Items Needing Review',
        subtitle: 'External application links + 90+ ATS custom PDFs',
        icon: AlertTriangle,
        onSelect: () => {
          onClose();
          onOpenNeedsReview();
        },
      },
      {
        id: 'act-export-csv',
        group: 'Actions',
        label: 'Export Applications to CSV',
        subtitle: 'Download spreadsheet of all tracked applications',
        icon: Download,
        onSelect: () => {
          onClose();
          void onExportCsv();
        },
      },
      {
        id: 'act-shortcuts',
        group: 'Actions',
        label: 'Keyboard Shortcuts',
        subtitle: 'View quick navigation keys (?)',
        icon: Keyboard,
        onSelect: () => {
          onClose();
          onOpenShortcuts();
        },
      },
      {
        id: 'act-account',
        group: 'Actions',
        label: 'Account & Security',
        subtitle: 'Change password or update display name',
        icon: User,
        onSelect: () => {
          onClose();
          onOpenAccount();
        },
      },
      {
        id: 'act-signout',
        group: 'Actions',
        label: 'Sign Out',
        subtitle: 'Lock workspace and return to login screen',
        icon: LogOut,
        onSelect: () => {
          onClose();
          void onSignOut();
        },
      },
      {
        id: 'nav-dashboard',
        group: 'Navigate',
        label: 'Home',
        subtitle: 'Auto-Apply hero, daily goal & funnel',
        icon: Home,
        onSelect: () => {
          onClose();
          onNavigate('dashboard');
        },
      },
      {
        id: 'nav-action-center',
        group: 'Navigate',
        label: 'Action Center',
        subtitle: 'Headline fixes, tailoring, held questions & follow-ups',
        icon: ListChecks,
        onSelect: () => {
          onClose();
          onNavigate('action-center');
        },
      },
      {
        id: 'nav-jobs',
        group: 'Navigate',
        label: 'Eligible Jobs',
        subtitle: 'Matched openings, Saved jobs & Auto-Apply',
        icon: Briefcase,
        onSelect: () => {
          onClose();
          onNavigate('jobs');
        },
      },
      {
        id: 'nav-outreach',
        group: 'Navigate',
        label: 'Founder Outreach',
        subtitle: 'Direct LinkedIn & email messages to hiring founders',
        icon: Send,
        onSelect: () => {
          onClose();
          onNavigate('outreach');
        },
      },
      {
        id: 'nav-inbox',
        group: 'Navigate',
        label: 'Tracker & Inbox',
        subtitle: 'Kanban pipeline, recruiter replies & calendar',
        icon: Inbox,
        onSelect: () => {
          onClose();
          onNavigate('inbox');
        },
      },
      {
        id: 'nav-profile',
        group: 'Navigate',
        label: 'Profile & Skills',
        subtitle: 'Universal resume details, preferences & answer bank',
        icon: User,
        onSelect: () => {
          onClose();
          onNavigate('profile');
        },
      },
      {
        id: 'nav-settings',
        group: 'Navigate',
        label: 'Settings',
        subtitle: 'AI provider, Local SLM, daily caps & backups',
        icon: Settings,
        onSelect: () => {
          onClose();
          onNavigate('settings');
        },
      },
      ...(isAdmin
        ? [
            {
              id: 'nav-admin',
              group: 'Navigate' as const,
              label: 'Admin Console',
              subtitle: 'Monitor users, Login IDs, applications & live browser preview',
              icon: ShieldCheck,
              onSelect: () => {
                onClose();
                onNavigate('admin');
              },
            },
          ]
        : []),
    ];

    const jobItems: CommandItem[] = jobs.map((job) => ({
      id: `job-${job.id}`,
      group: 'Eligible Jobs',
      label: `${job.title} — ${job.company}`,
      subtitle: `${job.location}${job.matchScore != null ? ` · ${Math.round(job.matchScore)}% match` : ''}`,
      icon: Briefcase,
      onSelect: () => {
        onClose();
        onNavigate('jobs');
      },
    }));

    const all = [...base, ...jobItems];
    const q = query.trim().toLowerCase();
    if (!q) return all.slice(0, 14);
    return all
      .filter((item) =>
        `${item.label} ${item.subtitle ?? ''} ${item.group}`.toLowerCase().includes(q)
      )
      .slice(0, 16);
  }, [
    isAdmin,
    jobs,
    query,
    onClose,
    onNavigate,
    onOpenResumeUpload,
    onOpenNeedsReview,
    onExportCsv,
    onOpenShortcuts,
    onOpenAccount,
    onSignOut,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (items.length === 0 ? 0 : (prev + 1) % items.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          items.length === 0 ? 0 : (prev - 1 + items.length) % items.length
        );
      } else if (e.key === 'Enter' && items[activeIndex]) {
        e.preventDefault();
        items[activeIndex].onSelect();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, items, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Quick search command palette"
      data-testid="command-palette"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-2xl overflow-hidden">
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border)]">
          <Search className="h-4 w-4 text-[var(--muted-foreground)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search jobs, pages, or actions..."
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--muted-foreground)]"
            aria-label="Search jobs, pages, or actions"
          />
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[var(--border)] text-[var(--muted-foreground)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto py-1.5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--muted-foreground)]">
              No matching jobs or actions.
            </div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              const showGroup = item.group !== prevGroup;
              const isSelected = idx === activeIndex;

              return (
                <div key={item.id}>
                  {showGroup && (
                    <div className="px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={item.onSelect}
                    className={cn(
                      'w-full px-4 py-2 text-left flex items-center gap-3 transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-[var(--secondary)] text-[var(--foreground)]'
                        : 'text-[var(--foreground)]/90 hover:bg-[var(--secondary)]/60'
                    )}
                  >
                    <Icon className="h-4 w-4 text-[var(--muted-foreground)] shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">{item.label}</div>
                      {item.subtitle && (
                        <div className="text-[11px] text-[var(--muted-foreground)] truncate">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
