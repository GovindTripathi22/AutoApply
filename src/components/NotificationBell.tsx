import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bell, Calendar, CheckCheck, CheckCircle2, Info } from 'lucide-react';
import type { AppNotificationRecord, NavSection } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface NotificationBellProps {
  notifications: AppNotificationRecord[];
  unreadCount: number;
  onRefresh: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
  onOpenNeedsReview: () => void;
}

export function NotificationBell({
  notifications,
  unreadCount,
  onRefresh,
  onNavigate,
  onOpenNeedsReview,
}: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const handleMarkAllRead = async () => {
    await ipcClient.invoke('notifications:markRead', { all: true });
    await onRefresh();
  };

  const handleClickItem = async (item: AppNotificationRecord) => {
    setOpen(false);
    if (item.id === -1) {
      onOpenNeedsReview();
      return;
    }
    if (!item.read && item.id > 0) {
      await ipcClient.invoke('notifications:markRead', { id: item.id });
      await onRefresh();
    }
    onNavigate(item.targetSection);
  };

  return (
    <div ref={containerRef} className="relative">
      <Button
        variant="ghost"
        size="icon"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void onRefresh();
        }}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        data-testid="notification-bell-btn"
        className="relative"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-[var(--card)]" />
        )}
      </Button>

      {open && (
        <div
          data-testid="notification-popover"
          className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl z-40 overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2">
            <div className="text-xs font-semibold">
              Notifications{unreadCount > 0 ? ` (${unreadCount})` : ''}
            </div>
            {notifications.some((n) => !n.read && n.id > 0) && (
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
              >
                <CheckCheck className="h-3 w-3" />
                Mark all read
              </button>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-[var(--border)]">
            {notifications.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-1">
                <Bell className="h-5 w-5 mx-auto text-[var(--muted-foreground)] opacity-50" />
                <div className="text-xs font-medium">All caught up</div>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Needs-review alerts, auto-apply updates, and interview notices appear here.
                </p>
              </div>
            ) : (
              notifications.map((item) => (
                <button
                  key={`${item.id}-${item.createdAt}`}
                  type="button"
                  onClick={() => void handleClickItem(item)}
                  className={cn(
                    'w-full px-4 py-3 text-left flex items-start gap-2.5 hover:bg-[var(--secondary)]/50 transition-colors cursor-pointer',
                    !item.read && 'bg-[var(--accent)]/5'
                  )}
                >
                  <div className="mt-0.5 shrink-0">
                    {item.kind === 'warning' ? (
                      <AlertTriangle className="h-4 w-4 text-amber-500" />
                    ) : item.kind === 'success' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : item.kind === 'interview' ? (
                      <Calendar className="h-4 w-4 text-[var(--accent)]" />
                    ) : (
                      <Info className="h-4 w-4 text-[var(--muted-foreground)]" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-xs font-semibold leading-snug">{item.title}</div>
                    <p className="text-[11px] text-[var(--muted-foreground)] leading-relaxed">
                      {item.message}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
