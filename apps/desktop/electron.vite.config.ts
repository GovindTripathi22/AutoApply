import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const DESKTOP_DIR = import.meta.dirname;

export default {
  main: {
    resolve: {
      alias: {
        '@autoapply/shared': path.resolve(DESKTOP_DIR, '../../packages/shared/src/index.ts'),
        '@autoapply/core': path.resolve(DESKTOP_DIR, '../../packages/core/src/index.ts'),
        '@autoapply/connectors': path.resolve(DESKTOP_DIR, '../../packages/connectors/src/index.ts'),
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        '@autoapply/shared': path.resolve(DESKTOP_DIR, '../../packages/shared/src/index.ts'),
      },
    },
  },
  renderer: {
    root: path.resolve(DESKTOP_DIR, '../..'),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(DESKTOP_DIR, '../../src'),
        '@autoapply/shared': path.resolve(DESKTOP_DIR, '../../packages/shared/src/index.ts'),
      },
    },
  },
};
