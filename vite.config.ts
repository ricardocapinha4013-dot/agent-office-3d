import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { DEFAULT_PORT, effectivePort, readConfig } from './scripts/lib/paths.mjs';

export function servicePortForDev(): number {
  try {
    return effectivePort(readConfig());
  } catch {
    return DEFAULT_PORT;
  }
}

export default defineConfig(({ command, mode }) => {
  const isVercel = process.env.VERCEL === '1' || mode === 'vercel';
  // A Vercel não é um build de GitHub Pages: tem de poder usar o modo ao vivo (base de dados).
  const isPages = mode === 'pages' && !isVercel;
  const servicePort = command === 'serve' && !isPages ? servicePortForDev() : DEFAULT_PORT;
  return {
    base: mode === 'pages' && !isVercel ? '/agent-office-3d/' : '/',
    plugins: [react(), tailwindcss()],
    define: {
      __DEPLOY_TARGET__: JSON.stringify(isPages ? 'pages' : 'local'),
      __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '0.1.0'),
    },
    build: {
      outDir: isVercel ? 'dist' : isPages ? 'dist-pages' : 'dist',
      emptyOutDir: true,
      chunkSizeWarningLimit: 1600,
      sourcemap: false,
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: {
        '/api': `http://127.0.0.1:${servicePort}`,
        '/ws': { target: `ws://127.0.0.1:${servicePort}`, ws: true },
      },
    },
    preview: { host: '127.0.0.1' },
  };
});
