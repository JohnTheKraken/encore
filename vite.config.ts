import { defineConfig } from 'vitest/config';

export default defineConfig({
  server: {
    port: 5175,
    strictPort: false,
  },
  test: {
    environment: 'node',
  },
});
