import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search, Trash2 } from 'lucide-react';
import type { LogEntry, LogLevel } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

type LevelFilter = LogLevel | 'all';

const LEVEL_STYLES: Record<LogLevel, string> = {
  debug: 'text-[var(--muted-foreground)]',
  info: 'text-sky-600 dark:text-sky-400',
  warn: 'text-amber-600 dark:text-amber-400',
  error: 'text-red-600 dark:text-red-400',
};

export function LogsView() {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [logFilePath, setLogFilePath] = useState<string>('');
  const [level, setLevel] = useState<LevelFilter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await ipcClient.invoke('logs:list', {
        level,
        search,
        limit: 200,
      });
      setEntries(res.entries);
      setLogFilePath(res.logFilePath);
    } finally {
      setLoading(false);
    }
  }, [level, search]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleClear = async () => {
    await ipcClient.invoke('logs:clear', {});
    await loadLogs();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Activity Log</h1>
          <p className="text-xs text-[var(--muted-foreground)] mt-1 truncate max-w-2xl">
            Recent background actions saved locally in {logFilePath || './data/logs/autoapply.log'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="outline" size="sm" onClick={loadLogs} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" onClick={handleClear}>
            <Trash2 className="h-3.5 w-3.5" />
            Clear Logs
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <CardTitle className="text-sm font-medium">
              Recent Events ({entries.length})
            </CardTitle>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1 p-1 bg-[var(--secondary)] rounded-md">
                {(['all', 'info', 'warn', 'error', 'debug'] as LevelFilter[]).map((lv) => (
                  <button
                    key={lv}
                    type="button"
                    onClick={() => setLevel(lv)}
                    className={cn(
                      'px-2.5 py-1 text-xs font-medium rounded capitalize transition-colors cursor-pointer',
                      level === lv
                        ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                        : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    )}
                  >
                    {lv}
                  </button>
                ))}
              </div>

              <div className="relative w-64">
                <Search className="h-3.5 w-3.5 text-[var(--muted-foreground)] absolute left-2.5 top-2.5" />
                <Input
                  aria-label="Filter logs"
                  placeholder="Search scope or message..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-8 h-8 text-xs"
                />
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {entries.length === 0 ? (
            <div className="py-12 text-center text-sm text-[var(--muted-foreground)]">
              No log entries match your current filter.
            </div>
          ) : (
            <div className="overflow-x-auto border border-[var(--border)] rounded-md">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--secondary)]/60 text-left text-[var(--muted-foreground)]">
                    <th className="py-2 px-3 font-medium w-44">Timestamp</th>
                    <th className="py-2 px-3 font-medium w-20">Level</th>
                    <th className="py-2 px-3 font-medium w-32">Scope</th>
                    <th className="py-2 px-3 font-medium">Message &amp; Context</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] font-mono">
                  {entries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[var(--secondary)]/40 align-top">
                      <td className="py-2 px-3 text-[var(--muted-foreground)] tabular-nums whitespace-nowrap">
                        {new Date(entry.timestamp).toLocaleString()}
                      </td>
                      <td className={cn('py-2 px-3 font-semibold uppercase', LEVEL_STYLES[entry.level])}>
                        {entry.level}
                      </td>
                      <td className="py-2 px-3 text-[var(--foreground)] whitespace-nowrap">
                        {entry.scope}
                      </td>
                      <td className="py-2 px-3 font-sans text-[var(--foreground)]">
                        <div>{entry.message}</div>
                        {entry.meta && Object.keys(entry.meta).length > 0 && (
                          <div className="mt-1 font-mono text-[11px] text-[var(--muted-foreground)] break-all">
                            {JSON.stringify(entry.meta)}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
