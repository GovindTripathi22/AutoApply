import { Menu, Tray, nativeImage, type BrowserWindow } from 'electron';

// Minimal 16x16 PNG icon encoded as data URL for headless/cross-platform tray support
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWElEQVR42mNgGDbgPxSPGrAIg1zAyMj4H4gZGRkZwDQjI+N/KA0CjIyM/9FoEBoqQJgG+Q8k0DSg0SA0VICkATQ5C5sGNA3INsA0IJsGNA1oNoBoQDUAAK7gE7H8X55nAAAAAElFTkSuQmCC';

export interface TrayController {
  setRunInBackground(enabled: boolean): void;
  destroy(): void;
}

export function createSystemTray(options: {
  getWindow: () => BrowserWindow | null;
  initialRunInBackground: boolean;
  onToggleRunInBackground: (enabled: boolean) => void;
  onQuit: () => void;
}): TrayController {
  let runInBackground = options.initialRunInBackground;
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  const tray = new Tray(icon);
  tray.setToolTip('AutoApply — Local-First Job Workspace');

  const showWindow = () => {
    const win = options.getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const rebuildMenu = () => {
    const menu = Menu.buildFromTemplate([
      {
        label: 'Open AutoApply',
        click: showWindow,
      },
      { type: 'separator' },
      {
        label: 'Run in Background',
        type: 'checkbox',
        checked: runInBackground,
        click: () => {
          runInBackground = !runInBackground;
          options.onToggleRunInBackground(runInBackground);
          rebuildMenu();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit AutoApply',
        click: options.onQuit,
      },
    ]);
    tray.setContextMenu(menu);
  };

  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  rebuildMenu();

  return {
    setRunInBackground(enabled: boolean) {
      runInBackground = enabled;
      rebuildMenu();
    },
    destroy() {
      tray.destroy();
    },
  };
}
