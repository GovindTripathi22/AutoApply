import {
  Briefcase,
  CheckSquare,
  FileText,
  FolderGit2,
  Inbox,
  LayoutDashboard,
  ScrollText,
  Send,
  Settings,
  User,
  X,
} from 'lucide-react';
import type { NavSection } from '@autoapply/shared';
import { cn } from '@/lib/utils';

export interface NavItem {
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
  { id: 'jobs', label: 'Jobs', icon: Briefcase },
  { id: 'outreach', label: 'Founder Outreach', icon: Send },
  { id: 'review-queue', label: 'Review Queue', icon: CheckSquare },
  { id: 'applications', label: 'Tailor & Apply', icon: FileText },
  { id: 'inbox', label: 'Tracker & Inbox', icon: Inbox },
  { id: 'profile', label: 'My Profile', icon: User },
  { id: 'projects', label: 'My Projects', icon: FolderGit2 },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'logs', label: 'Activity Log', icon: ScrollText },
];

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  activeProvider: string;
  eligibleJobsCount?: number;
  reviewQueueCount?: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  onSelect,
  activeProvider,
  eligibleJobsCount = 0,
  reviewQueueCount = 0,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const navContent = (
    <div className="flex h-full flex-col justify-between bg-[var(--card)] border-r border-[var(--border)] w-[240px]">
      <div>
        <div className="flex h-14 items-center justify-between px-5 border-b border-[var(--border)]">
          <span className="text-base font-bold tracking-tight text-[var(--foreground)] whitespace-nowrap">
            AutoApply
          </span>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="lg:hidden rounded-md p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--secondary)] hover:text-[var(--foreground)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav aria-label="Primary navigation" className="p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            const badgeCount =
              item.id === 'jobs'
                ? eligibleJobsCount
                : item.id === 'review-queue'
                  ? reviewQueueCount
                  : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelect(item.id);
                  onCloseMobile();
                }}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                  isActive
                    ? 'bg-[var(--secondary)] text-[var(--foreground)] font-semibold'
                    : 'text-[var(--muted-foreground)] hover:bg-[var(--secondary)]/60 hover:text-[var(--foreground)]'
                )}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={cn(
                      'h-4 w-4 shrink-0',
                      isActive ? 'text-[var(--accent)]' : 'text-[var(--muted-foreground)]'
                    )}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {badgeCount > 0 && (
                  <span className="text-xs font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                    {badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="p-4 border-t border-[var(--border)] text-xs text-[var(--muted-foreground)] space-y-1">
        <div className="flex items-center justify-between">
          <span>AI Engine</span>
          <span className="font-medium text-[var(--foreground)] capitalize">
            {activeProvider}
          </span>
        </div>
        <div className="text-[11px] text-[var(--muted-foreground)]">
          Saved locally on your device
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 sticky top-0 h-screen">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full">{navContent}</aside>
        </div>
      )}
    </>
  );
}
