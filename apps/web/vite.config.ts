import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LEGACY_PUBLIC_DIR = path.resolve(__dirname, '../../frontend/public');

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function limraSwAssetManifest(): Plugin {
  return {
    name: 'limra-sw-asset-manifest',
    writeBundle(options, bundle) {
      const outDir = options.dir || path.resolve(__dirname, 'dist');
      const shellUrls = [
        '/',
        '/index.html',
        '/admin.html',
        '/admin-login.html',
        '/portal.html',
        '/privacy.html',
        '/table/index.html',
        '/table/qr-admin.html',
      ];
      const bundleUrls = Object.keys(bundle || {})
        .filter((fileName) => /\.(js|mjs|css)$/i.test(fileName))
        .map((fileName) => '/' + fileName.replace(/\\/g, '/').replace(/^\/+/, ''));

      const assets = Array.from(new Set([...shellUrls, ...bundleUrls]));
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(
        path.join(outDir, 'sw-assets.json'),
        JSON.stringify(
          {
            cacheVersion: 'limra-pwa-v2.5',
            generatedAt: new Date().toISOString(),
            assets,
          },
          null,
          2,
        ),
        'utf8',
      );
    },
  };
}

function limraDevRoutingAndAssets(): Plugin {
  const staticPrefixes = ['/images/', '/media/', '/uploads/', '/vendor/'];
  return {
    name: 'limra-dev-routing-and-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = String(req.url || '/');
        const [rawPath, rawQuery] = rawUrl.split('?');
        const cleanPath = rawPath.replace(/\/+$/, '') || '/';
        const qs = rawQuery ? `?${rawQuery}` : '';

        // Serve static media/vendor assets from legacy frontend/public if not in apps/web/public
        if (staticPrefixes.some((p) => rawPath.startsWith(p))) {
          const excludedLegacyImg = ['food', 'tea.png'].join('_');
          if (rawPath.endsWith(excludedLegacyImg)) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          const rel = decodeURIComponent(rawPath).replace(/^\/+/, '');
          const localPublic = path.resolve(__dirname, 'public', rel);
          const legacyPublic = path.resolve(LEGACY_PUBLIC_DIR, rel);
          const target = fs.existsSync(localPublic) && fs.statSync(localPublic).isFile()
            ? localPublic
            : legacyPublic;

          if (
            target.startsWith(LEGACY_PUBLIC_DIR + path.sep) ||
            target.startsWith(path.resolve(__dirname, 'public') + path.sep)
          ) {
            if (fs.existsSync(target) && fs.statSync(target).isFile()) {
              const ext = path.extname(target).toLowerCase();
              res.statusCode = 200;
              res.setHeader('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
              fs.createReadStream(target).pipe(res);
              return;
            }
          }
        }

        // Clean route rewrites matching vercel.json & Electron main.cjs
        if (cleanPath === '/admin') {
          req.url = `/admin.html${qs}`;
        } else if (cleanPath === '/admin-login') {
          req.url = `/admin-login.html${qs}`;
        } else if (cleanPath === '/privacy') {
          req.url = `/privacy.html${qs}`;
        } else if (cleanPath === '/table') {
          req.url = `/table/index.html${qs}`;
        } else if (cleanPath === '/table/qr-admin') {
          req.url = `/table/qr-admin.html${qs}`;
        } else if (['/cashier', '/waiter', '/delivery', '/kitchen', '/stock-user'].includes(cleanPath)) {
          req.url = `/portal.html${qs}`;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  envDir: path.resolve(__dirname, '../..'),
  plugins: [
    react(),
    tailwindcss(),
    limraSwAssetManifest(),
    limraDevRoutingAndAssets(),
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/print-silent': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
        secure: false,
      },
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        secure: false,
        ws: false,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        admin: path.resolve(__dirname, 'admin.html'),
        adminLogin: path.resolve(__dirname, 'admin-login.html'),
        portal: path.resolve(__dirname, 'portal.html'),
        privacy: path.resolve(__dirname, 'privacy.html'),
        table: path.resolve(__dirname, 'table/index.html'),
        qrAdmin: path.resolve(__dirname, 'table/qr-admin.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('react') || id.includes('react-dom')) return 'vendor-react';
            if (id.includes('dexie')) return 'vendor-dexie';
            if (id.includes('@supabase')) return 'vendor-supabase';
            if (id.includes('qrcode')) return 'vendor-qr';
            if (id.includes('lucide-react')) return 'vendor-icons';
            return 'vendor';
          }
        },
      },
    },
  },
});
