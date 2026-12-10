import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Link2, Loader2, LogIn, Unplug } from 'lucide-react';
import type { PlatformConnectionKey, PlatformConnectionRecord } from '@autoapply/shared';
import { ipcClient } from '@/lib/ipcClient';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface PlatformConnectionsCardProps {
  compact?: boolean;
  onUpdated?: () => Promise<void>;
}

function openExternalSafe(url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function PlatformConnectionsCard({ compact = false, onUpdated }: PlatformConnectionsCardProps) {
  const [connections, setConnections] = useState<PlatformConnectionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyPlatform, setBusyPlatform] = useState<PlatformConnectionKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await ipcClient.invoke('platforms:listConnections');
      setConnections(res.connections);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleLogin = async (conn: PlatformConnectionRecord) => {
    setBusyPlatform(conn.platform);
    setNotice(null);
    try {
      // Open real platform sign-in page for the user
      openExternalSafe(conn.loginUrl);
      const res = await ipcClient.invoke('platforms:startLogin', { platform: conn.platform });
      setNotice(res.message);
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleConfirm = async (platform: PlatformConnectionKey) => {
    setBusyPlatform(platform);
    setNotice(null);
    try {
      const updated = await ipcClient.invoke('platforms:confirmConnected', { platform });
      setNotice(`${updated.label} connected and synced with AutoApply discovery & apply engine.`);
      await load();
      await onUpdated?.();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleDisconnect = async (platform: PlatformConnectionKey) => {
    setBusyPlatform(platform);
    setNotice(null);
    try {
      const updated = await ipcClient.invoke('platforms:disconnect', { platform });
      setNotice(`${updated.label} disconnected.`);
      await load();
      await onUpdated?.();
    } finally {
      setBusyPlatform(null);
    }
  };

  const connectedCount = connections.filter((c) => c.connected).length;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Link2 className="h-4 w-4 text-[var(--accent)]" />
            Direct Job Platform Logins
          </CardTitle>
          <CardDescription>
            {connectedCount > 0
              ? `${connectedCount} of ${connections.length} platforms connected`
              : 'Click Login to sign into Work at a Startup (YC), LinkedIn, Naukri, Foundit, Instahyre, or Wellfound'}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {notice && (
          <div className="rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-xs text-[var(--foreground)]">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="text-xs text-[var(--muted-foreground)] py-4">Loading platforms...</div>
        ) : (
          <div className={cn('divide-y divide-[var(--border)]', compact ? '' : 'border border-[var(--border)] rounded-md px-3')}>
            {connections.map((conn) => {
              const isBusy = busyPlatform === conn.platform;
              return (
                <div
                  key={conn.platform}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-[var(--foreground)]">
                        {conn.label}
                      </span>
                      {conn.connected ? (
                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium text-xs">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Connected
                        </span>
                      ) : conn.status === 'opening' ? (
                        <span className="text-amber-600 dark:text-amber-400 font-medium text-xs">
                          Waiting for sign-in
                        </span>
                      ) : (
                        <span className="text-[var(--muted-foreground)] text-xs">Not signed in</span>
                      )}
                    </div>
                    {!compact && (
                      <div className="text-[11px] text-[var(--muted-foreground)] truncate mt-0.5">
                        {conn.connected && conn.accountHint
                          ? conn.accountHint
                          : `Sign in at ${conn.loginUrl.replace(/^https?:\/\/(www\.)?/, '')}`}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {conn.connected ? (
                      <>
                        <a
                          href={conn.loginUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] px-2 py-1"
                        >
                          Open
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => void handleDisconnect(conn.platform)}
                          disabled={isBusy}
                        >
                          <Unplug className="h-3 w-3" />
                          Disconnect
                        </Button>
                      </>
                    ) : conn.status === 'opening' ? (
                      <>
                        <Button
                          variant="accent"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void handleConfirm(conn.platform)}
                          disabled={isBusy}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          Confirm Connected
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void handleLogin(conn)}
                          disabled={isBusy}
                        >
                          Re-open
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => void handleLogin(conn)}
                        disabled={isBusy}
                      >
                        {isBusy ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <LogIn className="h-3 w-3" />
                        )}
                        Login
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
