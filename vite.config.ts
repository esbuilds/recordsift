import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Three builds from one source (see docs/BROWSER.md):
//   npm run build          dist/web      UI for the local Node server (talks to /api over HTTP)
//   npm run build:browser  dist/browser  no server: the API runs in a Web Worker on SQLite WebAssembly
//   npm run build:demo     dist/demo     the browser build, opening on the synthetic demo family
// Dev: `npm start` (API on 5317) in one terminal with RECORDSIFT_DEV_ORIGIN=http://localhost:5173, then `npm run dev`.

// A static host may not let you set response headers, so the browser builds carry their policy in the page.
// connect-src 'self' is what makes "nothing uploaded" hold even if a bug or a dependency tried otherwise:
// the browser refuses any request to another origin. Map tiles (opt-in) are the one exception, as images.
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'", "style-src 'self' 'unsafe-inline'", "connect-src 'self'",
  "img-src 'self' data: https://tile.openstreetmap.org", "font-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');
const cspMeta = (): Plugin => ({
  name: 'recordsift-csp-meta',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }],
});

export default defineConfig(({ mode, command }) => {
  const local = mode === 'browser' || mode === 'demo';
  return {
    root: 'web',
    // Relative asset paths, so the static builds work from any folder of any host. The published site relies on
    // this: it is served under /recordsift/ with the browser build one level down in app/ (docs/DEPLOY.md), and
    // web/demo/e2e/site.spec.ts loads it that way. Nothing here may name the host or the folder.
    base: local ? './' : '/',
    plugins: [react(), ...(local && command === 'build' ? [cspMeta()] : [])],
    define: { __RECORDSIFT_MODE__: JSON.stringify(local ? mode : 'server') },
    // src/core/db.ts imports Node's SQLite and file modules for the server. The browser builds never call
    // that code path, so those imports resolve to a small stand-in.
    resolve: { alias: local ? [{ find: /^node:(sqlite|fs|path)$/, replacement: fileURLToPath(new URL('web/src/local/node-stubs.ts', import.meta.url)) }] : [] },
    worker: { format: 'es' as const },
    optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
    build: { outDir: local ? `../dist/${mode}` : '../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 900 },
    server: { host: '127.0.0.1', port: 5173, proxy: local ? undefined : { '/api': { target: 'http://127.0.0.1:5317', changeOrigin: true } } },
  };
});
