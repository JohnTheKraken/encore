import { defineConfig } from 'vitest/config';

export default defineConfig({
  assetsInclude: ['**/*.glb', '**/*.gltf'],
  server: {
    port: 5175,
    strictPort: false,
  },
  test: {
    environment: 'node',
  },
});
