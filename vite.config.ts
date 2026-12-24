import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({command, mode}) => {
  const environment = {...loadEnv(mode, process.cwd(), ''), ...process.env};
  if (command === 'build') {
    // The shared .env uses NODE_ENV=development for the API and Runtime.
    // Vite must still resolve production React/runtime exports for browser builds.
    process.env.NODE_ENV = 'production';
    process.env.VITE_USER_NODE_ENV = '';
  }
  const publicHostname = environment.APP_URL ? new URL(environment.APP_URL).hostname : undefined;
  const allowedHosts = Array.from(
    new Set(
      [
        publicHostname,
        ...(environment.DEV_ALLOWED_HOSTS || '')
          .split(',')
          .map((host) => host.trim())
          .filter(Boolean),
      ].filter((host): host is string => Boolean(host))
    )
  );
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'react-vendor',
                test: /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/,
                priority: 20,
              },
            ],
          },
        },
      },
    },
    server: {
      allowedHosts,
      proxy: {
        '/api': { target: environment.API_PROXY_TARGET || 'http://127.0.0.1:3000', changeOrigin: false },
        '/health': { target: environment.API_PROXY_TARGET || 'http://127.0.0.1:3000', changeOrigin: false },
      },
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
