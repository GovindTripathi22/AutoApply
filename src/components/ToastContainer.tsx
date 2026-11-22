import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface ToastItem {
  id: string;
  message: string;
  kind: 'success' | 'error' | 'info';
}

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={cn(
            'pointer-events-auto aa-enter rounded-lg border bg-[var(--card)] px-3.5 py-2.5 shadow-lg flex items-center gap-2.5 text-xs',
            toast.kind === 'success'
              ? 'border-emerald-500/40'
              : toast.kind === 'error'
                ? 'border-red-500/40'
                : 'border-[var(--border)]'
          )}
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
          ) : toast.kind === 'error' ? (
            <AlertCircle className="h-4 w-4 text-red-500 shrink-0" />
          ) : (
            <Info className="h-4 w-4 text-[var(--accent)] shrink-0" />
          )}
          <span className="flex-1 text-[var(--foreground)] leading-snug">{toast.message}</span>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
            className="text-[var(--muted-foreground)] hover:text-[var(--foreground)] cursor-pointer p-0.5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
