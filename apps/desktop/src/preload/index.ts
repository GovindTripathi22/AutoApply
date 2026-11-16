import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC_CONTRACT,
  type AutoApplyBridge,
  type IpcChannel,
  type IpcInput,
  type IpcOutput,
} from '@autoapply/shared';

const allowedChannels = new Set<string>(Object.keys(IPC_CONTRACT));

const bridge: AutoApplyBridge = {
  invoke<C extends IpcChannel>(channel: C, input?: IpcInput<C>): Promise<IpcOutput<C>> {
    if (!allowedChannels.has(channel)) {
      return Promise.reject(new Error(`Blocked unknown IPC channel: ${String(channel)}`));
    }
    return ipcRenderer.invoke(channel, input) as Promise<IpcOutput<C>>;
  },
};

contextBridge.exposeInMainWorld('autoapply', bridge);
