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

export const ipcClient: AutoApplyBridge = {
  async invoke<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutput<C>> {
    if (typeof window !== 'undefined' && window.autoapply) {
      return window.autoapply.invoke(channel, input);
    }

    const res = await fetch(`/api/ipc/${encodeURIComponent(channel)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input }),
    });

    const payload = (await res.json()) as {
      ok?: boolean;
      data?: IpcOutput<C>;
      error?: string;
    };

    if (!res.ok || !payload.ok || payload.data === undefined) {
      throw new Error(payload.error || `IPC request failed (${res.status})`);
    }

    return payload.data;
  },
};
