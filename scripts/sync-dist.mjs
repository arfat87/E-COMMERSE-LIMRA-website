import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(ROOT_DIR, 'apps', 'web', 'dist');
const ROOT_DIST_DIR = path.join(ROOT_DIR, 'dist');
const LEGACY_PUBLIC_DIR = path.join(ROOT_DIR, 'frontend', 'public');

const EXCLUDED_FILENAMES = new Set(['food_tea.png']);

function copyDirFiltered(srcDir, destDir, { overwrite = true } = {}) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (EXCLUDED_FILENAMES.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath, { overwrite });
    } else if (entry.isFile()) {
      if (!overwrite && fs.existsSync(destPath)) continue;
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function main() {
  if (!fs.existsSync(WEB_DIST_DIR)) {
    console.error(`[sync-dist] Missing build output at ${WEB_DIST_DIR}. Run apps/web build first.`);
    process.exit(1);
  }

  fs.rmSync(ROOT_DIST_DIR, { recursive: true, force: true });
  copyDirFiltered(WEB_DIST_DIR, ROOT_DIST_DIR, { overwrite: true });

  // Sync static media, images, uploads, and vendor libraries from frontend/public
  const assetSubdirs = ['images', 'media', 'uploads', 'vendor'];
  for (const sub of assetSubdirs) {
    const src = path.join(LEGACY_PUBLIC_DIR, sub);
    const dest = path.join(ROOT_DIST_DIR, sub);
    if (fs.existsSync(src)) {
      copyDirFiltered(src, dest, { overwrite: false });
    }
  }

  // Ensure root PWA / icon / SEO files are present (preferring apps/web/dist if already emitted)
  const rootStaticFiles = [
    'sw.js',
    'manifest.json',
    'icons.svg',
    'robots.txt',
    'sitemap.xml',
    'favicon.ico',
    'favicon.png',
    'favicon.svg',
    'apple-touch-icon.png',
  ];
  for (const fileName of rootStaticFiles) {
    const src = path.join(LEGACY_PUBLIC_DIR, fileName);
    const dest = path.join(ROOT_DIST_DIR, fileName);
    if (!fs.existsSync(dest) && fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
    }
  }

  // Guarantee non-tea placeholder images exist
  const imagesDir = path.join(ROOT_DIST_DIR, 'images');
  const fallbackFood = path.join(imagesDir, 'placeholder_food.jpg');
  for (const ph of ['placeholder_dessert.jpg', 'placeholder_beverage.jpg']) {
    const target = path.join(imagesDir, ph);
    if (!fs.existsSync(target) && fs.existsSync(fallbackFood)) {
      fs.copyFileSync(fallbackFood, target);
    }
  }

  // Remove any accidental food_tea.png if present
  const teaPath = path.join(imagesDir, 'food_tea.png');
  if (fs.existsSync(teaPath)) {
    fs.rmSync(teaPath, { force: true });
  }

  // Verify required build parity artifacts
  const requiredArtifacts = [
    'index.html',
    'admin.html',
    'admin-login.html',
    'portal.html',
    'privacy.html',
    'table/index.html',
    'table/qr-admin.html',
    'sw.js',
    'sw-assets.json',
    'manifest.json',
  ];
  for (const rel of requiredArtifacts) {
    const full = path.join(ROOT_DIST_DIR, rel);
    if (!fs.existsSync(full)) {
      console.error(`[sync-dist] Missing required artifact in dist/: ${rel}`);
      process.exit(1);
    }
  }

  console.log('[sync-dist] Synced apps/web/dist + static assets into root dist/ successfully.');
}

main();
