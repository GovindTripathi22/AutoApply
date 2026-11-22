import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['⌘', 'K'], label: 'Open Quick Search (Ctrl+K on Windows/Linux)' },
  { keys: ['?'], label: 'Show Keyboard Shortcuts' },
  { keys: ['G', 'H'], label: 'Go to Home' },
  { keys: ['G', 'J'], label: 'Go to Eligible Jobs' },
  { keys: ['G', 'O'], label: 'Go to Founder Outreach' },
  { keys: ['G', 'I'], label: 'Go to Tracker & Inbox' },
  { keys: ['G', 'P'], label: 'Go to Profile & Skills' },
  { keys: ['Esc'], label: 'Close active modal or drawer' },
];

export function KeyboardShortcutsModal({ open, onClose }: KeyboardShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Keyboard className="h-4 w-4 text-[var(--accent)]" />
            Keyboard Shortcuts
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close shortcuts">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="p-5 divide-y divide-[var(--border)]">
          {SHORTCUTS.map((item) => (
            <div
              key={item.label}
              className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-4"
            >
              <span className="text-xs text-[var(--foreground)]/90">{item.label}</span>
              <div className="flex items-center gap-1 shrink-0">
                {item.keys.map((k) => (
                  <kbd
                    key={k}
                    className="min-w-[22px] text-center px-1.5 py-0.5 text-[11px] font-mono rounded border border-[var(--border)] bg-[var(--secondary)] text-[var(--foreground)]"
                  >
                    {k}
                  </kbd>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
