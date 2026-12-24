import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import fs from 'node:fs'
import path from 'node:path'

function limraSwAssetManifest() {
  return {
    name: 'limra-sw-asset-manifest',
    writeBundle(options, bundle) {
      const outDir = options.dir || path.resolve(__dirname, 'dist')
      const shellUrls = [
        '/',
        '/index.html',
        '/admin.html',
        '/admin-login.html',
        '/portal.html',
        '/privacy.html',
        '/table/index.html',
        '/table/qr-admin.html'
      ]
      const bundleUrls = Object.keys(bundle || {})
        .filter((fileName) => /\.(js|mjs|css)$/i.test(fileName))
        .map((fileName) => '/' + fileName.replace(/\\/g, '/').replace(/^\/+/, ''))

      const assets = Array.from(new Set([...shellUrls, ...bundleUrls]))
      fs.mkdirSync(outDir, { recursive: true })
      fs.writeFileSync(
        path.join(outDir, 'sw-assets.json'),
        JSON.stringify({
          cacheVersion: 'limra-pwa-v2.5',
          generatedAt: new Date().toISOString(),
          assets
        }, null, 2),
        'utf8'
      )
    }
  }
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    limraSwAssetManifest(),
    {
      name: 'dev-admin-rewrite',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url === '/admin' || req.url === '/admin/') {
            req.url = '/admin.html';
          }
          const portalPath = String(req.url || '').split('?')[0].replace(/\/+$/, '');
          if (['/cashier', '/waiter', '/delivery', '/kitchen', '/stock-user'].includes(portalPath)) {
            req.url = '/portal.html';
          }
          next();
        });
      }
    }
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/print-silent': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
        secure: false
      },
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        secure: false,
        ws: false
      }
    }
  },
  preview: {
    host: '127.0.0.1',
    port: 4173
  },
  build: {
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        admin: path.resolve(__dirname, 'admin.html'),
        adminLogin: path.resolve(__dirname, 'admin-login.html'),
        privacy: path.resolve(__dirname, 'privacy.html'),
        portal: path.resolve(__dirname, 'portal.html'),
        table: path.resolve(__dirname, 'table/index.html'),
        qrAdmin: path.resolve(__dirname, 'table/qr-admin.html')
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('chart.js')) return 'vendor-chart';
            if (id.includes('qrcode')) return 'vendor-qr';
            return 'vendor';
          }
        }
      }
    }
  }
})
