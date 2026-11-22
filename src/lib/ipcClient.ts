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

// Keep session token strictly in JS memory (never localStorage or sessionStorage)
let inMemoryAuthToken: string | null = null;
let unauthorizedListener: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedListener = handler;
}

async function postIpcOnce<C extends IpcChannel>(
  channel: C,
  input: IpcInput<C> | undefined,
  headers: Record<string, string>
): Promise<{
  status: number;
  ok: boolean;
  isJson: boolean;
  payload: { ok?: boolean; data?: IpcOutput<C>; error?: string } | null;
}> {
  const res = await fetch('/api/ipc', {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: JSON.stringify({ channel, input }),
  });

  const rawText = await res.text();
  const contentType = res.headers.get('content-type') ?? '';
  const looksJson =
    contentType.includes('application/json') ||
    rawText.trimStart().startsWith('{') ||
    rawText.trimStart().startsWith('[');

  if (!looksJson) {
    return { status: res.status, ok: res.ok, isJson: false, payload: null };
  }

  try {
    const parsed = JSON.parse(rawText) as {
      ok?: boolean;
      data?: IpcOutput<C>;
      error?: string;
    };
    return { status: res.status, ok: res.ok, isJson: true, payload: parsed };
  } catch {
    return { status: res.status, ok: res.ok, isJson: false, payload: null };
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

    // Retry once if the preview proxy returned a transient HTML wake-up/error page
    if (!attempt.isJson || attempt.status >= 502) {
      await new Promise((resolve) => setTimeout(resolve, 900));
      attempt = await postIpcOnce(channel, input, headers);
    }

    if (attempt.status === 401 && !channel.startsWith('auth:')) {
      inMemoryAuthToken = null;
      unauthorizedListener?.();
    }

    if (!attempt.isJson || !attempt.payload) {
      throw new Error(
        `Could not reach the AutoApply server (HTTP ${attempt.status}). Please refresh the page and try again.`
      );
    }

    if (!attempt.ok || !attempt.payload.ok || attempt.payload.data === undefined) {
      throw new Error(attempt.payload.error || `IPC request failed (${attempt.status})`);
    }

    return attempt.payload.data;
  },
};
