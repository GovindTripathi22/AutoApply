import type {
  AutoApplyBridge,
  IpcChannel,
  IpcInput,
  IpcOutput,
} from '@autoapply/shared';

declare global {
  interface Window {
    autoapply?: AutoApplyBridge;
  }
}

export class RateLimitError extends Error {
  readonly status = 429;
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = Math.max(1, retryAfterSeconds);
  }
}

const IFRAME_SESSION_KEY = 'aa_iframe_session';

function isEmbeddedIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

// Keep session token in JS memory for top-level windows (relies on HttpOnly cookie across reloads).
// When embedded inside a cross-origin preview iframe where cookies may be partitioned, mirror into
// tab-scoped sessionStorage (never localStorage) so reload inside the iframe also stays signed in.
let inMemoryAuthToken: string | null = (() => {
  if (!isEmbeddedIframe()) return null;
  try {
    return window.sessionStorage.getItem(IFRAME_SESSION_KEY);
  } catch {
    return null;
  }
})();

let unauthorizedListener: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
  if (isEmbeddedIframe()) {
    try {
      if (token) {
        window.sessionStorage.setItem(IFRAME_SESSION_KEY, token);
      } else {
        window.sessionStorage.removeItem(IFRAME_SESSION_KEY);
      }
    } catch {
      // sessionStorage unavailable in restricted iframe
    }
  }
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedListener = handler;
}

const READ_ONLY_CHANNEL_PATTERNS = [
  /:get[A-Z]/,
  /:list([A-Z]|$)/,
  /:me$/,
  /:search$/,
  /:check[A-Z]/,
  /:renderPreviewHtml$/,
  /:exportCsv$/,
  /:exportIcs$/,
  /^db:stats$/,
];

/**
 * Returns true only for idempotent read-only IPC channels that are safe to retry
 * on transient proxy/gateway errors (502/503/504). Mutations are NEVER retried.
 */
export function isReadOnlyIpcChannel(channel: string): boolean {
  return READ_ONLY_CHANNEL_PATTERNS.some((re) => re.test(channel));
}

async function postIpcOnce<C extends IpcChannel>(
  channel: C,
  input: IpcInput<C> | undefined,
  headers: Record<string, string>
): Promise<{
  status: number;
  ok: boolean;
  isJson: boolean;
  retryAfterSeconds: number;
  payload: { ok?: boolean; data?: IpcOutput<C>; error?: string } | null;
}> {
  const res = await fetch('/api/ipc', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ channel, input }),
  });

  const retryHeader = Number(res.headers.get('retry-after') ?? '');
  const retryAfterSeconds = Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : 5;

  const rawText = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  const looksJson =
    contentType.includes('application/json') ||
    rawText.trimStart().startsWith('{') ||
    rawText.trimStart().startsWith('[');

  if (!looksJson) {
    return { status: res.status, ok: res.ok, isJson: false, retryAfterSeconds, payload: null };
  }

  try {
    const parsed = JSON.parse(rawText) as {
      ok?: boolean;
      data?: IpcOutput<C>;
      error?: string;
    };
    return { status: res.status, ok: res.ok, isJson: true, retryAfterSeconds, payload: parsed };
  } catch {
    return { status: res.status, ok: res.ok, isJson: false, retryAfterSeconds, payload: null };
  }
}

export const ipcClient: AutoApplyBridge = {
  async invoke<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutput<C>> {
    if (typeof window !== 'undefined' && window.autoapply) {
      return window.autoapply.invoke(channel, input);
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (inMemoryAuthToken) {
      headers.Authorization = `Bearer ${inMemoryAuthToken}`;
    }

    let attempt = await postIpcOnce(channel, input, headers);

    // Retry once ONLY for read-only channels on transient proxy/gateway errors (never retry mutations)
    if (
      isReadOnlyIpcChannel(channel) &&
      (!attempt.isJson || attempt.status === 502 || attempt.status === 503 || attempt.status === 504)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      attempt = await postIpcOnce(channel, input, headers);
    }

    if (attempt.status === 429) {
      throw new RateLimitError(
        attempt.payload?.error ||
          `Too many requests. Retrying in ${attempt.retryAfterSeconds}s.`,
        attempt.retryAfterSeconds
      );
    }

    if (attempt.status === 401 && !channel.startsWith('auth:')) {
      setAuthToken(null);
      unauthorizedListener?.();
    }

    if (!attempt.isJson || !attempt.payload) {
      throw new Error(
        `Could not reach the AutoApply server (HTTP ${attempt.status}). Please refresh the page and try again.`
      );
    }

    if (!attempt.ok || !attempt.payload.ok || !('data' in attempt.payload)) {
      throw new Error(attempt.payload.error || `IPC request failed (${attempt.status})`);
    }

    return attempt.payload.data as IpcOutput<C>;
  },
};
