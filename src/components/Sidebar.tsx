import { useState } from 'react';
import {
  Briefcase,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderGit2,
  Inbox,
  LayoutDashboard,
  ListChecks,
  ScrollText,
  Send,
  Settings,
  ShieldCheck,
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

export const PRIMARY_NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Home', icon: LayoutDashboard },
  { id: 'action-center', label: 'Action Center', icon: ListChecks },
  { id: 'jobs', label: 'Jobs', icon: Briefcase },
  { id: 'applications', label: 'Resume Maker', icon: FileText },
  { id: 'outreach', label: 'Founder & HR Mail', icon: Send },
  { id: 'inbox', label: 'Tracker & Inbox', icon: Inbox },
  { id: 'profile', label: 'Universal Resume', icon: User },
];

export const MORE_NAV_ITEMS: NavItem[] = [
  { id: 'review-queue', label: 'Review Queue', icon: CheckSquare },
  { id: 'projects', label: 'Projects', icon: FolderGit2 },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'logs', label: 'Activity Log', icon: ScrollText },
];

export const NAV_ITEMS: NavItem[] = [...PRIMARY_NAV_ITEMS, ...MORE_NAV_ITEMS];

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  activeProvider: string;
  eligibleJobsCount?: number;
  reviewQueueCount?: number;
  isAdmin?: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  onSelect,
  activeProvider,
  eligibleJobsCount = 0,
  reviewQueueCount = 0,
  isAdmin = false,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const isMoreActive = MORE_NAV_ITEMS.some((item) => item.id === activeSection);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const showMore = moreExpanded || isMoreActive;

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const isActive = activeSection === item.id;
    const badgeCount =
      item.id === 'jobs'
        ? eligibleJobsCount
        : item.id === 'review-queue' || item.id === 'action-center'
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
          'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors whitespace-nowrap text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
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
  };

  const navContent = (
    <div className="flex h-full flex-col justify-between bg-[var(--card)] border-r border-[var(--border)] w-[232px]">
      <div className="overflow-y-auto">
        <div className="flex h-14 items-center justify-between px-5 border-b border-[var(--border)]">
          <span className="font-editorial text-xl font-medium tracking-tight text-[var(--primary)] whitespace-nowrap">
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
          {PRIMARY_NAV_ITEMS.map(renderItem)}

          <div className="pt-3 mt-3 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={() => setMoreExpanded((prev) => !prev)}
              aria-expanded={showMore}
              className="w-full flex items-center justify-between px-3 py-1.5 rounded-md text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]/40 transition-colors cursor-pointer"
            >
              <span>More tools</span>
              {showMore ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>

            {showMore && (
              <div className="mt-1 space-y-0.5">
                {MORE_NAV_ITEMS.map(renderItem)}
              </div>
            )}
          </div>

          {isAdmin && (
            <div className="pt-3 mt-3 border-t border-[var(--border)]">
              <button
                type="button"
                data-testid="sidebar-admin-nav"
                onClick={() => {
                  onSelect('admin');
                  onCloseMobile();
                }}
                aria-current={activeSection === 'admin' ? 'page' : undefined}
                className={cn(
                  'w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-sm font-medium transition-colors whitespace-nowrap text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                  activeSection === 'admin'
                    ? 'bg-[var(--accent)]/12 text-[var(--foreground)] font-semibold'
                    : 'text-[var(--muted-foreground)] hover:bg-[var(--secondary)]/60 hover:text-[var(--foreground)]'
                )}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <ShieldCheck
                    className={cn(
                      'h-4 w-4 shrink-0',
                      activeSection === 'admin'
                        ? 'text-[var(--accent)]'
                        : 'text-[var(--muted-foreground)]'
                    )}
                  />
                  <span className="truncate">Admin Console</span>
                </span>
              </button>
            </div>
          )}
        </nav>
      </div>

      <div className="p-4 border-t border-[var(--border)] text-xs text-[var(--muted-foreground)] space-y-0.5">
        <div className="flex items-center justify-between">
          <span>Local AI</span>
          <span className="font-medium text-[var(--foreground)] capitalize">
            {activeProvider}
          </span>
        </div>
        <div className="text-[11px] text-[var(--muted-foreground)]">
          100% free &amp; private on your device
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
