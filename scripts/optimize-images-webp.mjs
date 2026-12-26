#!/usr/bin/env node
/**
 * LIMRA Restaurant Monorepo — Image WebP Optimization CLI
 *
 * Scans `frontend/public/media` & `apps/web/public/images` (or `--dir=...`)
 * for `.png` / `.jpg` / `.jpeg` files > 100 KB and converts them to `.webp`
 * using `ffmpeg` (non-destructive unless `--prune` is explicitly passed).
 *
 * Usage:
 *   node scripts/optimize-images-webp.mjs [--dry-run] [--prune] [--dir=path]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const isDryRun = args.includes("--dry-run");
const shouldPrune = args.includes("--prune");
const customDirArg = args.find((a) => a.startsWith("--dir="));
const minBytes = 100 * 1024;

const targetDirs = customDirArg
  ? [path.resolve(ROOT_DIR, customDirArg.slice("--dir=".length))]
  : [
      path.join(ROOT_DIR, "frontend/public/media"),
      path.join(ROOT_DIR, "apps/web/public/images"),
    ];

function walkImages(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkImages(full, out);
    } else if (/\.(png|jpe?g)$/i.test(entry.name)) {
      const stat = fs.statSync(full);
      if (stat.size > minBytes) {
        out.push({ path: full, size: stat.size });
      }
    }
  }
  return out;
}

const candidates = targetDirs.flatMap((d) => walkImages(d));
console.log(
  `[optimize-images-webp] Found ${candidates.length} image(s) > 100 KB across ${targetDirs.length} directory(ies).`
);

let totalBefore = 0;
let totalAfter = 0;
let convertedCount = 0;

for (const item of candidates) {
  const webpPath = item.path.replace(/\.(png|jpe?g)$/i, ".webp");
  const relIn = path.relative(ROOT_DIR, item.path);
  const relOut = path.relative(ROOT_DIR, webpPath);

  if (isDryRun) {
    console.log(`[dry-run] Would convert ${relIn} (${(item.size / 1024).toFixed(1)} KB) -> ${relOut}`);
    totalBefore += item.size;
    continue;
  }

  try {
    execFileSync(
      "ffmpeg",
      ["-y", "-i", item.path, "-c:v", "libwebp", "-quality", "82", "-compression_level", "6", webpPath],
      { stdio: "ignore" }
    );
    const outStat = fs.statSync(webpPath);
    totalBefore += item.size;
    totalAfter += outStat.size;
    convertedCount += 1;
    const savedPct = (((item.size - outStat.size) / item.size) * 100).toFixed(1);
    console.log(
      `✓ ${relIn} (${(item.size / 1024).toFixed(1)} KB) -> ${relOut} (${(outStat.size / 1024).toFixed(1)} KB, -${savedPct}%)`
    );
    if (shouldPrune && outStat.size < item.size) {
      fs.unlinkSync(item.path);
    }
  } catch (err) {
    console.error(`✗ Failed to convert ${relIn}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

if (!isDryRun) {
  const savedKb = ((totalBefore - totalAfter) / 1024).toFixed(1);
  console.log(
    `[optimize-images-webp] Converted ${convertedCount}/${candidates.length} file(s). Total savings: ${savedKb} KB.`
  );
}
