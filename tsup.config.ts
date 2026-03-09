import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/sidecar/server.ts'],
  format: ['esm'],
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  dts: true,
  splitting: false,
  external: [
    'better-sqlite3',
    '@ruvector/router',
    '@ruvector/sona',
    '@ruvector/core',
    '@ruvector/attention',
    '@ruvector/gnn',
    '@ruvector/graph-node',
    '@ruvector/ruvllm',
    '@ruvector/rvf-wasm',
  ],
});
