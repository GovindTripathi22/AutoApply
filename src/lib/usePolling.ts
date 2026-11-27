import { useEffect, useRef } from 'react';
import { RateLimitError } from './ipcClient';

export interface UsePollingOptions {
  enabled: boolean;
  intervalMs: number;
  immediate?: boolean;
  onPoll: () => Promise<void> | void;
  onError?: (error: unknown) => void;
}

/**
 * Shared polling hook that:
 * - pauses automatically when the browser tab is hidden (`document.hidden`)
 * - never overlaps in-flight requests (schedules the next tick after completion)
 * - backs off exponentially on 429 RateLimitError (honoring `Retry-After`)
 * - cleans up timers and visibility listeners cleanly on unmount
 */
export function usePolling({
  enabled,
  intervalMs,
  immediate = false,
  onPoll,
  onError,
}: UsePollingOptions): void {
  const onPollRef = useRef(onPoll);
  const onErrorRef = useRef(onError);
  onPollRef.current = onPoll;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let backoffMultiplier = 1;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleNext = (delayMs: number) => {
      clearTimer();
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      timer = setTimeout(() => {
        void runTick();
      }, Math.max(250, delayMs));
    };

    const runTick = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.hidden) return;

      inFlight = true;
      let nextDelay = intervalMs;
      try {
        await onPollRef.current();
        backoffMultiplier = 1;
      } catch (err) {
        onErrorRef.current?.(err);
        if (err instanceof RateLimitError) {
          const retryMs = err.retryAfterSeconds * 1000;
          backoffMultiplier = Math.min(8, backoffMultiplier * 2);
          nextDelay = Math.max(retryMs, intervalMs * backoffMultiplier);
        } else {
          backoffMultiplier = Math.min(4, backoffMultiplier * 2);
          nextDelay = intervalMs * backoffMultiplier;
        }
      } finally {
        inFlight = false;
        if (!cancelled) {
          scheduleNext(nextDelay);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.hidden) {
        clearTimer();
      } else if (!inFlight) {
        void runTick();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    if (immediate) {
      void runTick();
    } else {
      scheduleNext(intervalMs);
    }

    return () => {
      cancelled = true;
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [enabled, intervalMs, immediate]);
}
