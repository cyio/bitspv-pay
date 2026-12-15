import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { createHtmlPlugin } from 'vite-plugin-html';
import { viteSingleFile } from 'vite-plugin-singlefile';
import path from 'path';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const { version } = JSON.parse(readFileSync('./package.json', 'utf-8'));

let sdkVersion = 'unknown';
try {
  sdkVersion = JSON.parse(readFileSync('./node_modules/@bsv/sdk/package.json', 'utf-8')).version;
} catch {
  /* SDK metadata unavailable — leave as unknown */
}

/**
 * Reproducible build timestamp.
 *
 * The offline artifact is published with a SHA256 for users to verify and pin,
 * so the same commit must produce the same bytes. `new Date()` cannot: every
 * run would embed a different string and change the hash. Order:
 *   1. `SOURCE_DATE_EPOCH` (reproducible-builds convention, seconds since epoch)
 *   2. the commit time of HEAD — stable per commit, which is what a release is
 *   3. wall clock, only when git metadata is unavailable (e.g. tarball build)
 */
function resolveBuildTime(): string {
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  if (Number.isFinite(epoch) && epoch > 0) return new Date(epoch * 1000).toISOString();
  try {
    const commitEpoch = Number(execFileSync('git', ['log', '-1', '--format=%ct']).toString().trim());
    if (Number.isFinite(commitEpoch) && commitEpoch > 0) return new Date(commitEpoch * 1000).toISOString();
  } catch {
    /* not a git checkout — fall through to wall clock */
  }
  return new Date().toISOString();
}

const buildTime = resolveBuildTime();

export default defineConfig(({ mode }) => {
  loadEnv(mode, process.cwd(), '');

  return {
    plugins: [
      react({
        babel: {
          plugins: [['babel-plugin-react-compiler', { target: '19' }]],
        },
      }),
      createHtmlPlugin({
        pages: [
          {
            entry: 'src/main.jsx',
            filename: 'index.html',
            template: 'index.offline.html',
          },
        ],
        minify: true,
      }),
      viteSingleFile(),
    ],
    optimizeDeps: { esbuildOptions: { target: 'esnext' } },
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __BUILD_TIME__: JSON.stringify(buildTime),
      __BSV_SDK_VERSION__: JSON.stringify(sdkVersion),
      __BUILD_MODE__: JSON.stringify(mode),
      'import.meta.env.VITE_OFFLINE_BUILD': '"true"',
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(version),
    },
    build: {
      target: 'ES2022',
      outDir: 'dist-offline',
      assetsInlineLimit: 100_000_000,
      cssCodeSplit: false,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: path.resolve(__dirname, 'index.offline.html'),
      },
      terserOptions: {
        compress: {
          drop_console: true,
          drop_debugger: true,
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
  };
});
