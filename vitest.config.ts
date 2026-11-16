import path from 'path';
import { defineConfig } from 'vitest/config';

const rootDir = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'src'),
      '@autoapply/shared': path.resolve(rootDir, 'packages/shared/src/index.ts'),
      '@autoapply/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@autoapply/connectors': path.resolve(rootDir, 'packages/connectors/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'src/**/*.test.ts'],
  },
});
