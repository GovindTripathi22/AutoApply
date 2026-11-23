declare module 'electron' {
  export interface BrowserWindowConstructorOptions {
    width?: number;
    height?: number;
    minWidth?: number;
    minHeight?: number;
    show?: boolean;
    title?: string;
    autoHideMenuBar?: boolean;
    webPreferences?: {
      preload?: string;
      contextIsolation?: boolean;
      nodeIntegration?: boolean;
      sandbox?: boolean;
    };
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    webContents: {
      on(event: string, listener: (...args: unknown[]) => void): void;
      setWindowOpenHandler(
        handler: (details: { url: string }) => { action: 'allow' | 'deny' }
      ): void;
    };
    loadURL(url: string): Promise<void>;
    loadFile(filePath: string): Promise<void>;
    on(event: string, listener: (...args: unknown[]) => void): this;
    once(event: string, listener: (...args: unknown[]) => void): this;
    show(): void;
    hide(): void;
    focus(): void;
    isVisible(): boolean;
    isMinimized(): boolean;
    restore(): void;
    destroy(): void;
  }

  export const shell: {
    openExternal(url: string): Promise<void>;
  };

  export class Tray {
    constructor(image: NativeImage | string);
    setToolTip(toolTip: string): void;
    setContextMenu(menu: Menu | null): void;
    on(event: string, listener: (...args: unknown[]) => void): this;
    destroy(): void;
  }

  export class NativeImage {
    isEmpty(): boolean;
  }

  export const nativeImage: {
    createFromDataURL(dataURL: string): NativeImage;
    createEmpty(): NativeImage;
  };

  export interface MenuItemConstructorOptions {
    label?: string;
    type?: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';
    checked?: boolean;
    click?: () => void;
  }

  export class Menu {
    static buildFromTemplate(template: MenuItemConstructorOptions[]): Menu;
  }

  export const app: {
    whenReady(): Promise<void>;
    getPath(name: string): string;
    quit(): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
    requestSingleInstanceLock(): boolean;
    setLoginItemSettings?(settings: { openAtLogin: boolean; openAsHidden?: boolean }): void;
  };

  export const powerMonitor: {
    on(event: 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen', listener: () => void): void;
  };

  export const ipcMain: {
    handle(
      channel: string,
      listener: (event: unknown, ...args: unknown[]) => unknown
    ): void;
  };

  export const ipcRenderer: {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  };

  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  };

  export const safeStorage: {
    isEncryptionAvailable(): boolean;
    encryptString(plainText: string): Buffer;
    decryptString(encrypted: Buffer): string;
  };

  export class Notification {
    constructor(options?: { title?: string; body?: string; silent?: boolean });
    static isSupported(): boolean;
    show(): void;
  }
}
