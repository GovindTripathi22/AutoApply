# AutoApply Desktop (Experimental)

The primary, production-supported way to run AutoApply locally is the Node + Vite web app from the repository root (`npm run dev` or `npm run build && npm start`).

`apps/desktop` contains an experimental Electron wrapper with:
- `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`
- `will-navigate` and `setWindowOpenHandler` guards routing external links to the OS browser
- System tray background toggle and OS keychain (`safeStorage`) secret encryption

## Notes
- `apps/desktop` is intentionally excluded from root `npm install` to avoid downloading Electron binaries on headless/server installs.
- To experiment with Electron locally, configure npm workspaces or install Electron inside `apps/desktop` and build the web frontend (`npm run build` at the root) before running `electron-vite`.
