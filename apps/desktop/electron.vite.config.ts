import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default {
  main: {
    resolve: {
      alias: {
        '@autoapply/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
        '@autoapply/core': path.resolve(__dirname, '../../packages/core/src/index.ts'),
        '@autoapply/connectors': path.resolve(__dirname, '../../packages/connectors/src/index.ts'),
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        '@autoapply/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
  renderer: {
    root: path.resolve(__dirname, '../..'),
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '../../src'),
        '@autoapply/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
};
